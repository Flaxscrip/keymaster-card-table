// The Library's door.
//
// A private Archon node keeps the Library's items and files and is joined to no
// network. This service is the only way in. It does four things:
//
//   1. Login. A member signs a one-time number with their own wallet. No DID is
//      created, so it works although the member's wallet and the Library live
//      on different networks (a challenge and response would need both sides to
//      resolve each other's DIDs on one network).
//   2. Levels. The guest list is a Card Room on the public network. The door
//      asks Keymaster's testGroup which of its groups the member passes.
//   3. Identities. The private node can only check a signature of an identity
//      it holds, so the door copies the member's identity in from the public
//      node at every login and again on a timer. Until it is copied again the
//      private node would still accept a key the member has since replaced.
//   4. Passing on. Members read the private node; those who may add things can
//      file items there, signed by their own wallet; files stream in and out.
//
// The door never signs anything for a member and holds no member keys.

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import express from 'express';
import Keymaster from '@didcid/keymaster';
import WalletMemory from '@didcid/keymaster/wallet/json-memory';
import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import { mountCatalogue } from './catalogue.mjs';

const LEVELS = ['member', 'moderator', 'admin', 'owner'];
const atLeast = (level, wanted) => LEVELS.indexOf(level) >= LEVELS.indexOf(wanted);

const MINUTE = 60_000;
const LOGIN_WINDOW = 2 * MINUTE;      // how long a one-time number stays good
const SESSION_LIFE = 12 * 60 * MINUTE;
const RECHECK = 5 * MINUTE;           // how often a session's level and identity are looked at again
const TICKET_LIFE = 6 * 60 * MINUTE;  // a link to one file, for players that can't send headers

// Who signed something. An identity that has published an assertion key signs
// with both of its keys, so Keymaster gives a list of proofs and not one.
const signedOnlyBy = (proof, did) => {
    const proofs = [proof].flat().filter(Boolean);
    return proofs.length > 0 && proofs.every(one => String(one.verificationMethod || '').split('#')[0] === did);
};

export function readConfig(env = process.env) {
    const need = name => {
        if (!env[name]) throw new Error(`${name} is not set`);
        return env[name];
    };
    return {
        port: Number(env.LIBRARY_PORT || 4260),
        name: env.LIBRARY_NAME || 'Library',
        room: need('LIBRARY_ROOM'),
        publicNode: need('LIBRARY_PUBLIC_NODE').replace(/\/+$/, ''),
        privateNode: need('LIBRARY_PRIVATE_NODE').replace(/\/+$/, ''),
        adminKey: need('LIBRARY_PRIVATE_ADMIN_KEY'),
        ipfsApi: need('LIBRARY_IPFS_API').replace(/\/+$/, ''),
        origins: (env.LIBRARY_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
        statePath: env.LIBRARY_STATE || './door-state.json',
        recheckMs: Number(env.LIBRARY_RECHECK_MS || RECHECK),
        // The catalogue: a local model (Ollama) that describes each file. Empty turns it off.
        ollama: (env.LIBRARY_OLLAMA || '').replace(/\/+$/, ''),
        model: env.LIBRARY_MODEL || 'qwen3:8b',
        embedModel: env.LIBRARY_EMBED_MODEL || 'nomic-embed-text',
        visionModel: env.LIBRARY_VISION_MODEL || 'moondream',
        indexPath: env.LIBRARY_INDEX || './door-index.json',
        categories: (env.LIBRARY_CATEGORIES || '').split(',').map(c => c.trim()).filter(Boolean),
        // The catalogue of sources read in place (see catalogue.mjs and workshop.mjs).
        sourcesPath: env.LIBRARY_SOURCES || './sources.json',
        videoSeats: Number(env.LIBRARY_VIDEO_SEATS) || 3, // videos the door will repack or convert at once
        cataloguePath: env.LIBRARY_CATALOGUE || './catalogue.db',
        textPath: env.LIBRARY_TEXT || './catalogue-text.db',
        coverDir: env.LIBRARY_COVERS || './catalogue-covers',
    };
}

// A Keymaster with an empty wallet: enough to check proofs and group membership
// against one node. It owns no identity and can sign nothing.
async function reader(url) {
    const gatekeeper = new GatekeeperClient();
    await gatekeeper.connect({ url });
    const keymaster = new Keymaster({ gatekeeper, wallet: new WalletMemory(), cipher: new CipherNode(), passphrase: randomBytes(24).toString('hex') });
    await keymaster.newWallet(undefined, true);
    return { gatekeeper, keymaster };
}

export async function createDoor(config) {
    const pub = await reader(config.publicNode);
    const priv = await reader(config.privateNode);
    const admin = { 'x-archon-admin-key': config.adminKey, 'content-type': 'application/json' };

    const nonces = new Map();   // one-time number -> { did, until }
    const sessions = new Map(); // token -> { did, level, until, checked }
    const tickets = new Map();  // key -> { cid, until }
    let state = { removed: {}, collections: {}, places: {}, thumbs: {} };
    try { state = { ...state, ...JSON.parse(await readFile(config.statePath, 'utf8')) }; } catch { /* first run */ }
    const saveState = () => writeFile(config.statePath, JSON.stringify(state, null, 2));
    // The owner can move the library to another Card Room from the table. That
    // choice is kept with the door's records and wins over LIBRARY_ROOM.
    if (state.room?.did) config = { ...config, room: state.room.did };

    // ---- The guest list ----
    // The room is its Members group. It names the Moderators and Admins groups,
    // which are nested inside it, so testGroup on a lower level passes for a
    // higher one. The owner is whoever controls the room.
    async function levelOf(did, roomDid = config.room) {
        const room = await pub.gatekeeper.resolveDID(roomDid);
        const card = room.didDocumentData?.cardRoom;
        if (!card?.admins || !card?.moderators) throw new Error('That is not a Card Room');
        if (room.didDocument?.controller === did) return 'owner';
        if (await pub.keymaster.testGroup(card.admins, did)) return 'admin';
        if (await pub.keymaster.testGroup(card.moderators, did)) return 'moderator';
        if (await pub.keymaster.testGroup(roomDid, did)) return 'member';
        return null;
    }

    // ---- Identities ----
    // Copy an identity's signed history from the public node into the private
    // one. The private node checks every signature itself; a forged history is
    // not accepted.
    async function bringIn(did) {
        const exported = await fetch(`${config.publicNode}/api/v1/dids/export`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dids: [did] }),
        });
        if (!exported.ok) throw new Error(`The public node could not export ${did}`);
        const events = await exported.json();
        if (!events?.[0]?.length) throw new Error('That identity is not known on the public node');
        const imported = await fetch(`${config.privateNode}/api/v1/dids/import`, { method: 'POST', headers: admin, body: JSON.stringify(events) });
        if (!imported.ok) throw new Error(`The private node refused the identity: ${await imported.text()}`);
        const processed = await fetch(`${config.privateNode}/api/v1/events/process`, { method: 'POST', headers: admin });
        if (!processed.ok) throw new Error(`The private node could not process the identity: ${await processed.text()}`);
    }

    // ---- Sessions ----
    const fail = (res, status, message) => res.status(status).json({ error: message });

    async function session(req) {
        const token = (req.get('authorization') || '').replace(/^Bearer /i, '');
        const found = sessions.get(token);
        if (!found || found.until < Date.now()) {
            sessions.delete(token);
            return null;
        }
        // A seat can be taken away, and a key replaced, while a session is open.
        if (Date.now() - found.checked > (config.recheckMs ?? RECHECK)) {
            const level = await levelOf(found.did);
            if (!level) {
                sessions.delete(token);
                return null;
            }
            await bringIn(found.did);
            found.level = level;
            found.checked = Date.now();
        }
        return found;
    }

    const needs = wanted => async (req, res, next) => {
        try {
            const who = await session(req);
            if (!who) return fail(res, 401, 'Sign in first.');
            if (!atLeast(who.level, wanted)) return fail(res, 403, `Only a ${wanted} or above can do that.`);
            req.who = who;
            next();
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    };

    const app = express();
    app.disable('x-powered-by');
    app.use((req, res, next) => {
        const origin = req.get('origin');
        // Always: a file shown in a picture (no origin sent) must not be reused from
        // the browser's cache for a script that asks for the same address.
        res.set('vary', 'origin');
        if (origin && config.origins.includes(origin)) {
            res.set('access-control-allow-origin', origin);
            res.set('access-control-allow-headers', 'authorization, content-type, range');
            res.set('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
            res.set('access-control-expose-headers', 'content-range, accept-ranges, content-length');
        }
        if (req.method === 'OPTIONS') return res.sendStatus(204);
        next();
    });
    const json = express.json({ limit: '1mb' });

    app.get('/library/status', (req, res) => res.json({ name: config.name, room: config.room, levels: LEVELS }));

    // ---- Login ----
    app.post('/library/login/start', json, (req, res) => {
        const did = String(req.body?.did || '');
        if (!did.startsWith('did:')) return fail(res, 400, 'Send the DID you are signing in as.');
        const nonce = randomBytes(24).toString('hex');
        nonces.set(nonce, { did, until: Date.now() + LOGIN_WINDOW });
        // The wallet signs exactly this, so a signature made for one library can't open another.
        res.json({ sign: { library: config.room, did, nonce } });
    });

    app.post('/library/login/finish', json, async (req, res) => {
        try {
            const signed = req.body?.signed;
            const asked = nonces.get(signed?.nonce);
            nonces.delete(signed?.nonce);
            if (!asked || asked.until < Date.now()) return fail(res, 401, 'That sign-in ran out. Start again.');
            if (signed.library !== config.room || signed.did !== asked.did) return fail(res, 401, 'That signature is for something else.');
            if (!signedOnlyBy(signed.proof, asked.did)) return fail(res, 401, 'That was signed by a different identity.');

            const level = await levelOf(asked.did);
            if (!level) return fail(res, 403, 'That identity has no seat in this library\'s Card Room.');
            // Bring the identity in first: the private node then checks the proof against its current key.
            await bringIn(asked.did);
            if (!(await priv.keymaster.verifyProof(signed))) return fail(res, 401, 'The signature does not check out.');

            const token = randomBytes(32).toString('hex');
            sessions.set(token, { did: asked.did, level, until: Date.now() + SESSION_LIFE, checked: Date.now() });
            res.json({ token, level, name: config.name, expires: new Date(Date.now() + SESSION_LIFE).toISOString() });
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    });

    app.post('/library/logout', needs('member'), (req, res) => {
        for (const [token, found] of sessions) if (found === req.who) sessions.delete(token);
        res.json({ ok: true });
    });

    app.get('/library/me', needs('member'), (req, res) => res.json({ did: req.who.did, level: req.who.level }));

    // ---- Moving the library to another Card Room ----
    // Only the owner can, and only to a room they also own, so the library
    // can't be handed to someone else or left with nobody able to move it
    // back. Items stay filed under the room they were added in: the new room
    // starts with empty shelves, and moving back brings the old ones back.
    app.post('/library/room', json, needs('owner'), async (req, res) => {
        try {
            const next = String(req.body?.room || '');
            if (!next.startsWith('did:')) return fail(res, 400, 'Send the DID of the Card Room.');
            if (next === config.room) return res.json({ room: config.room });
            // Asked of the public node now, not taken from the session.
            if (await levelOf(req.who.did) !== 'owner') return fail(res, 403, 'Only the owner can move the library.');
            let level = null;
            try { level = await levelOf(req.who.did, next); } catch { return fail(res, 400, 'That is not a Card Room this library can find.'); }
            if (level !== 'owner') return fail(res, 403, 'You can only move the library to a Card Room you own.');

            state.room = { did: next, from: config.room, by: req.who.did, at: new Date().toISOString() };
            await saveState();
            config = { ...config, room: next };
            // Everyone else signs in again, against the new guest list.
            for (const [token, found] of sessions) if (found !== req.who) sessions.delete(token);
            nonces.clear();
            tickets.clear();
            req.who.checked = Date.now();
            res.json({ room: next });
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    });

    // ---- The private node, passed on ----
    // A member's wallet points its Keymaster at the door's own address and
    // files items itself, on the local registry, signed with its own key. The door
    // decides who may read and who may write; the node checks the signatures.
    // (Keymaster's gatekeeper client keeps only the host of the address it is
    // given, so these routes have to sit at /api/v1 and not under a folder.)
    const node = async (path, init) => fetch(`${config.privateNode}/api/v1${path}`, init);
    const relay = async (res, answer) => {
        res.status(answer.status);
        res.set('content-type', answer.headers.get('content-type') || 'application/json');
        res.send(Buffer.from(await answer.arrayBuffer()));
    };

    const READS = [/^\/did\/[^/]+(\/genesis)?$/, /^\/ready$/, /^\/version$/, /^\/registries$/, /^\/block\/[^/]+\/(latest|[^/]+)$/, /^\/ipfs\/(json|text)\/[^/]+$/];
    app.get(/^\/api\/v1(\/.*)$/, needs('member'), async (req, res) => {
        const path = req.params[0];
        if (!READS.some(read => read.test(path))) return fail(res, 404, 'The door does not pass that on.');
        const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
        relay(res, await node(path + query));
    });

    // Filing or changing an item is one signed operation.
    app.post('/api/v1/did', json, needs('member'), async (req, res) => {
        const operation = req.body;
        if (!signedOnlyBy(operation?.proof, req.who.did)) return fail(res, 403, 'Sign with the identity you signed in as.');
        if (operation.type === 'create') {
            if (!atLeast(req.who.level, 'moderator')) return fail(res, 403, 'Only a moderator or above can add to the library.');
            if (operation.registration?.type !== 'asset' || operation.registration?.registry !== 'local') {
                return fail(res, 400, 'Library items are assets on the local registry.');
            }
        }
        // Changes and deletions of an item are open to whoever filed it; the node enforces that.
        relay(res, await node('/did', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(operation) }));
    });

    // Small JSON and text bodies Keymaster stores beside an item.
    app.post(/^\/api\/v1\/ipfs\/(json|text)$/, needs('moderator'), express.raw({ type: '*/*', limit: '4mb' }), async (req, res) => {
        relay(res, await node(`/ipfs/${req.params[0]}`, { method: 'POST', headers: { 'content-type': req.get('content-type') || 'application/json' }, body: req.body }));
    });

    const ipfs = (path, init) => fetch(`${config.ipfsApi}${path}`, { method: 'POST', ...init });

    // ---- Items ----
    // Every item is an asset whose data has a "library" member naming this room.
    async function roomItems() {
        const found = await node('/query', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ where: { '$.*': { '$in': ['library'] } } }),
        });
        if (!found.ok) throw new Error('The private node could not list the library.');
        const dids = (await found.json()).filter(did => !state.removed[did]);
        const docs = await Promise.all(dids.map(did => priv.gatekeeper.resolveDID(did).catch(() => null)));
        return docs.filter(doc => doc?.didDocumentData?.library?.room === config.room && !doc.didDocumentMetadata?.deactivated).map(asItem);
    }
    const later = {}; // set further down, once the catalogue is defined
    const asItem = doc => ({
        did: doc.didDocument.id,
        by: doc.didDocument.controller,
        created: doc.didDocumentMetadata.created,
        updated: doc.didDocumentMetadata.updated,
        version: Number(doc.didDocumentMetadata.versionSequence || 1),
        ...doc.didDocumentData.library,
    });

    app.get('/library/items', needs('member'), async (req, res) => {
        try {
            const items = await inTurn(async () => {
                const list = await roomItems();
                await sync(list);
                return list;
            });
            const listed = items.map(item => {
                const at = places()[item.did] || '';
                const cut = at.lastIndexOf('/');
                return { ...item, folder: cut < 0 ? '' : at.slice(0, cut), name: at.slice(cut + 1) };
            });
            res.json(listed);
            later.catalogue?.(listed);
        } catch (error) {
            fail(res, error.status || 502, String(error?.message || error));
        }
    });

    // ---- The folder tree ----
    // The library's folders are real IPFS directories, kept in the private
    // node's IPFS file system under one root per Card Room. A folder, or the
    // whole library, has one CID and can be listed, pinned or exported with
    // plain IPFS tools. Each item's signed record still says who filed it; the
    // door arranges the tree and remembers which entry belongs to which item.
    const rootOf = () => `/library/${config.room.split(':').pop()}`;
    const abs = folder => folder ? `${rootOf()}/${folder}` : rootOf();
    const places = () => (state.places[config.room] ||= {});
    const refuse = (status, message) => Object.assign(new Error(message), { status });
    const mfs = async (verb, args, flags = '') => {
        const answer = await ipfs(`/files/${verb}?${args.map(arg => `arg=${encodeURIComponent(arg)}`).join('&')}${flags}`);
        const text = await answer.text();
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
        if (!answer.ok) throw new Error(body?.Message || `The file system could not ${verb}.`);
        return body;
    };
    const exists = path => mfs('stat', [path]).then(() => true, () => false);
    const entries = async path => (await mfs('ls', [path], '&long=true'))?.Entries || [];

    // One change to the tree at a time.
    let line = Promise.resolve();
    const inTurn = job => {
        const next = line.catch(() => undefined).then(job);
        line = next;
        return next;
    };

    function cleanName(name) {
        const cleaned = String(name ?? '').replace(/[\u0000-\u001f\/\\]/g, ' ').trim().slice(0, 80);
        if (!cleaned || cleaned === '.' || cleaned === '..') throw refuse(400, "That name can't be used.");
        return cleaned;
    }
    function cleanPath(path) {
        const parts = String(path ?? '').split('/').map(part => part.trim()).filter(Boolean);
        if (parts.length > 12) throw refuse(400, 'Folders can be twelve deep at most.');
        return parts.map(cleanName).join('/');
    }
    async function freeName(dir, wanted) {
        const taken = new Set((await entries(dir)).map(entry => entry.Name));
        if (!taken.has(wanted)) return wanted;
        const dot = wanted.lastIndexOf('.');
        const [stem, ending] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ''];
        for (let n = 2; ; n++) if (!taken.has(`${stem} (${n})${ending}`)) return `${stem} (${n})${ending}`;
    }
    async function place(item, folder) {
        if (!item.file?.cid) return;
        await mfs('mkdir', [abs(folder)], '&parents=true');
        const name = await freeName(abs(folder), cleanName(item.file.name || item.title || 'file'));
        await mfs('cp', [`/ipfs/${item.file.cid}`, `${abs(folder)}/${name}`]);
        places()[item.did] = folder ? `${folder}/${name}` : name;
    }
    // Keep the tree and the items in step: a new item is put at the root, and
    // an item that was removed or revoked leaves the tree.
    async function sync(items) {
        const here = places(), live = new Set(items.map(item => item.did));
        let changed = false;
        for (const item of items) if (!here[item.did]) { await place(item, ''); changed = true; }
        for (const [did, at] of Object.entries(here)) {
            if (live.has(did)) continue;
            await mfs('rm', [`${rootOf()}/${at}`]).catch(() => undefined);
            delete here[did];
            changed = true;
        }
        if (changed) await saveState();
    }
    async function tree() {
        await mfs('mkdir', [rootOf()], '&parents=true');
        const folders = [];
        const walk = async at => {
            for (const entry of await entries(abs(at))) {
                if (entry.Type !== 1) continue;
                const path = at ? `${at}/${entry.Name}` : entry.Name;
                folders.push(path);
                await walk(path);
            }
        };
        await walk('');
        return { folders: folders.sort((a, b) => a.localeCompare(b)), cid: (await mfs('stat', [rootOf()])).Hash };
    }
    const answerTree = (res, job) => inTurn(async () => { await job(); return tree(); })
        .then(result => res.json(result), error => fail(res, error.status || 502, String(error?.message || error)));

    app.get('/library/tree', needs('member'), (req, res) => answerTree(res, async () => undefined));

    app.post('/library/folders', json, needs('moderator'), (req, res) => answerTree(res, async () => {
        const path = cleanPath(req.body?.path);
        if (!path) throw refuse(400, 'Send the path of the folder.');
        await mfs('mkdir', [abs(path)], '&parents=true');
    }));

    // Only an empty folder can be removed.
    app.delete('/library/folders', needs('moderator'), (req, res) => answerTree(res, async () => {
        const path = cleanPath(req.query.path);
        if (!path || !(await exists(abs(path)))) throw refuse(404, 'No such folder.');
        if ((await entries(abs(path))).length) throw refuse(409, 'Only an empty folder can be removed.');
        await mfs('rm', [abs(path)], '&recursive=true');
    }));

    // Move an item into a folder, or move or rename a folder.
    app.post('/library/move', json, needs('moderator'), (req, res) => answerTree(res, async () => {
        const to = cleanPath(req.body?.to);
        if (req.body?.item) {
            const did = String(req.body.item);
            const at = places()[did];
            if (!at) {
                // Just filed, and not in the tree yet.
                const doc = await priv.gatekeeper.resolveDID(did).catch(() => null);
                if (doc?.didDocumentData?.library?.room !== config.room || doc.didDocumentMetadata?.deactivated || state.removed[did]) throw refuse(404, 'No such item in this library.');
                await place(asItem(doc), to);
            } else {
                const cut = at.lastIndexOf('/');
                if ((cut < 0 ? '' : at.slice(0, cut)) === to) return;
                await mfs('mkdir', [abs(to)], '&parents=true');
                const name = await freeName(abs(to), at.slice(cut + 1));
                await mfs('mv', [`${rootOf()}/${at}`, `${abs(to)}/${name}`]);
                places()[did] = to ? `${to}/${name}` : name;
            }
        } else {
            const from = cleanPath(req.body?.folder);
            if (!from || !(await exists(abs(from)))) throw refuse(404, 'No such folder.');
            const name = req.body?.name ? cleanName(req.body.name) : from.split('/').pop();
            const dest = to ? `${to}/${name}` : name;
            if (dest === from) return;
            if (`${dest}/`.startsWith(`${from}/`)) throw refuse(400, "A folder can't go inside itself.");
            if (await exists(abs(dest))) throw refuse(409, `There is already something called ${name} there.`);
            await mfs('mkdir', [abs(to)], '&parents=true');
            await mfs('mv', [abs(from), abs(dest)]);
            const here = places();
            for (const [did, at] of Object.entries(here)) if (at.startsWith(`${from}/`)) here[did] = dest + at.slice(from.length);
        }
        await saveState();
    }));

    // A collection is a name on items, so one with nothing in it yet would not
    // exist anywhere. The door keeps those names, per room, so a new collection
    // is there for everyone to file into.
    const named = () => state.collections[config.room] || [];
    app.get('/library/collections', needs('member'), (req, res) => res.json(named()));
    app.post('/library/collections', json, needs('moderator'), async (req, res) => {
        const name = String(req.body?.name || '').trim().slice(0, 40);
        if (!name) return fail(res, 400, 'Send the name of the collection.');
        if (!named().includes(name)) {
            state.collections[config.room] = [...named(), name].slice(-500);
            await saveState();
        }
        res.json(named());
    });

    // An admin can take any item off the shelves. The item's signed record
    // stays on the node (only its owner can revoke it); the door stops listing it.
    app.delete('/library/items/:did', needs('admin'), async (req, res) => {
        state.removed[req.params.did] = { by: req.who.did, at: new Date().toISOString() };
        await saveState();
        res.json({ ok: true });
    });

    // ---- Files ----

    // The body is streamed straight through; nothing is held in memory.
    app.post('/library/files', needs('moderator'), async (req, res) => {
        const answer = await node('/ipfs/stream', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Readable.toWeb(req), duplex: 'half' });
        if (!answer.ok) return relay(res, answer);
        const cid = (await answer.text()).replace(/"/g, '').trim();
        const stat = await ipfs(`/files/stat?arg=/ipfs/${cid}`).then(a => a.json()).catch(() => ({}));
        res.json({ cid, bytes: stat.Size ?? null });
    });

    // A player can't send a session header, so it gets a link good for one file for a while.
    app.post('/library/files/:cid/ticket', needs('member'), (req, res) => {
        const key = randomBytes(24).toString('hex');
        tickets.set(key, { cid: req.params.cid, until: Date.now() + TICKET_LIFE });
        res.json({ path: `/library/files/${req.params.cid}?k=${key}`, expires: new Date(Date.now() + TICKET_LIFE).toISOString() });
    });

    // The same for a whole shelf at once, so the table can show its pictures.
    app.post('/library/tickets', json, needs('member'), (req, res) => {
        const cids = (Array.isArray(req.body?.cids) ? req.body.cids : []).filter(cid => /^[a-z0-9]+$/i.test(cid)).slice(0, 2000);
        const until = Date.now() + TICKET_LIFE;
        res.json(Object.fromEntries(cids.map(cid => {
            const key = randomBytes(24).toString('hex');
            tickets.set(key, { cid, until });
            return [cid, `/library/files/${cid}?k=${key}`];
        })));
    });

    app.get('/library/files/:cid', async (req, res) => {
        try {
            const { cid } = req.params;
            if (!/^[a-z0-9]+$/i.test(cid)) return fail(res, 400, 'Not a CID.');
            const ticket = tickets.get(String(req.query.k || ''));
            const allowed = (ticket && ticket.cid === cid && ticket.until > Date.now()) || await session(req);
            if (!allowed) return fail(res, 401, 'Sign in first.');

            const stat = await ipfs(`/files/stat?arg=/ipfs/${cid}`);
            if (!stat.ok) return fail(res, 404, 'No such file here.');
            const size = (await stat.json()).Size;
            res.set('accept-ranges', 'bytes');
            res.set('content-type', /^[\w.+-]+\/[\w.+-]+$/.test(String(req.query.type || '')) ? req.query.type : 'application/octet-stream');
            res.set('cache-control', 'private, max-age=31536000, immutable');

            // Seeking in a film asks for a part of the file.
            let start = 0, end = size - 1;
            const range = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
            if (range && (range[1] || range[2])) {
                if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), size - 1); }
                else start = Math.max(size - Number(range[2]), 0);
                if (start > end || start >= size) return res.status(416).set('content-range', `bytes */${size}`).end();
                res.status(206).set('content-range', `bytes ${start}-${end}/${size}`);
            }
            res.set('content-length', String(end - start + 1));
            const part = await ipfs(`/cat?arg=${cid}&offset=${start}&length=${end - start + 1}`);
            if (!part.ok || !part.body) return fail(res, 502, 'The file could not be read.');
            Readable.fromWeb(part.body).on('error', () => res.destroy()).pipe(res);
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    });

    // ---- Previews ----
    // A small picture of a photo, or of an early page of a PDF, drawn once by
    // the door and kept in the private node's IPFS beside the file. The file
    // itself is never changed, and nothing leaves the private node.
    const WIDTH = 480, PDF_PARTS = new URL('../node_modules/pdfjs-dist/', import.meta.url).pathname;
    async function withPdf(cid, job) {
        const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
        // The renderer reads only the parts of the file it needs, through the door's own file route.
        const key = randomBytes(24).toString('hex');
        tickets.set(key, { cid, until: Date.now() + 5 * MINUTE });
        const task = getDocument({
            url: `http://127.0.0.1:${config.port}/library/files/${cid}?k=${key}`, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144, verbosity: 0,
            wasmUrl: `${PDF_PARTS}wasm/`, standardFontDataUrl: `${PDF_PARTS}standard_fonts/`, cMapUrl: `${PDF_PARTS}cmaps/`, iccUrl: `${PDF_PARTS}iccs/`,
        });
        try {
            return await job(await task.promise);
        } finally {
            tickets.delete(key);
            await task.destroy().catch(() => undefined);
        }
    }
    const drawPdf = cid => withPdf(cid, async doc => {
        const { createCanvas } = await import('@napi-rs/canvas');
        {
            // A scanned book often opens on a dark cover or a blank leaf: take the
            // first of the early pages that has something to read on it.
            let first = null;
            for (let n = 1; n <= Math.min(8, doc.numPages); n++) {
                const page = await doc.getPage(n);
                const view = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
                const canvas = createCanvas(Math.round(view.width), Math.min(Math.round(view.height), WIDTH * 3));
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                await page.render({ canvasContext: ctx, viewport: view, canvas }).promise;
                const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                let ink = 0;
                for (let i = 0; i < pixels.length; i += 16) if (pixels[i] + pixels[i + 1] + pixels[i + 2] < 600) ink++;
                const share = ink / (pixels.length / 16);
                first ||= canvas;
                if (share > 0.02 && share < 0.6) return await canvas.encode('jpeg', 80);
            }
            return first ? await first.encode('jpeg', 80) : null;
        }
    });
    async function drawPicture(cid) {
        const { createCanvas, loadImage } = await import('@napi-rs/canvas');
        const size = (await (await ipfs(`/files/stat?arg=/ipfs/${cid}`)).json()).Size;
        if (!(size > 0) || size > 80e6) return null;
        const picture = await loadImage(Buffer.from(await (await ipfs(`/cat?arg=${cid}`)).arrayBuffer()));
        const scale = Math.min(1, WIDTH / picture.width);
        const canvas = createCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
        canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
        return canvas.encode('jpeg', 80);
    }
    // One drawing at a time; a second request for the same file waits for the first.
    const drawing = new Map(), noPreview = new Set();
    let easel = Promise.resolve();
    function preview(cid, type) {
        if (state.thumbs[cid]) return Promise.resolve(state.thumbs[cid]);
        const kind = type === 'application/pdf' ? 'pdf' : type.startsWith('image/') ? 'picture' : null;
        if (!kind || noPreview.has(`${kind}:${cid}`)) return Promise.resolve(null);
        if (!drawing.has(cid)) {
            const job = easel.then(async () => {
                const timer = new Promise((_, late) => setTimeout(() => late(new Error('too slow')), 90_000).unref());
                const jpeg = await Promise.race([kind === 'pdf' ? drawPdf(cid) : drawPicture(cid), timer]);
                if (!jpeg) throw new Error('nothing to draw');
                const form = new FormData();
                form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'preview.jpg');
                const added = await (await ipfs('/add?pin=true&cid-version=1', { body: form })).json();
                state.thumbs[cid] = added.Hash;
                await saveState();
                return added.Hash;
            }).catch(() => { noPreview.add(`${kind}:${cid}`); return null; }).finally(() => drawing.delete(cid));
            drawing.set(cid, job);
            easel = job;
        }
        return drawing.get(cid);
    }
    app.get('/library/thumbs/:cid', async (req, res) => {
        try {
            const { cid } = req.params;
            if (!/^[a-z0-9]+$/i.test(cid)) return fail(res, 400, 'Not a CID.');
            const ticket = tickets.get(String(req.query.k || ''));
            const allowed = (ticket && ticket.cid === cid && ticket.until > Date.now()) || await session(req);
            if (!allowed) return fail(res, 401, 'Sign in first.');
            const thumb = await preview(cid, String(req.query.type || ''));
            if (!thumb) return fail(res, 404, 'No preview for that file.');
            const picture = await ipfs(`/cat?arg=${thumb}`);
            if (!picture.ok || !picture.body) return fail(res, 502, 'The preview could not be read.');
            res.set('content-type', 'image/jpeg');
            res.set('cache-control', 'private, max-age=31536000, immutable');
            Readable.fromWeb(picture.body).on('error', () => res.destroy()).pipe(res);
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    });

    // ---- The catalogue ----
    // A local model reads the opening of each file and writes a catalogue
    // entry: title, author, year, category, topics and a short summary. The
    // entries are the library's index, and what the Ask box answers from.
    // Everything runs on this machine; a model that runs elsewhere is refused.
    const CATEGORIES = config.categories?.length ? config.categories : ['Engineering', 'Science and Mathematics', 'Technology and Computing', 'Agriculture and Gardening',
        'Cooking and Food', 'Health and Medicine', 'Crafts and Trades', 'Home and Building', 'History and Biography', 'Arts and Music', 'Literature', 'Business and Law',
        'Travel and Places', 'Family and Personal', 'Reference', 'Other'];
    const local = name => !/cloud/i.test(name);
    const cataloguing = !!config.ollama && [config.model, config.embedModel, config.visionModel].every(local);
    let index = {};
    try { index = JSON.parse(await readFile(config.indexPath, 'utf8')); } catch { /* none yet */ }
    const saveIndex = () => writeFile(config.indexPath, JSON.stringify(index));
    const ollama = async (path, body, ms = 180_000) => {
        const answer = await fetch(config.ollama + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
        if (!answer.ok) throw new Error(`The model answered ${answer.status}`);
        return answer.json();
    };
    const think = async (system, user, format) => JSON.parse((await ollama('/api/chat', {
        model: config.model, stream: false, think: false, format, options: { temperature: 0, num_ctx: 8192 },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    })).message.content);
    const embed = async text => (await ollama('/api/embed', { model: config.embedModel, input: text.slice(0, 6000) })).embeddings[0];
    const pack = vector => Buffer.from(new Float32Array(vector).buffer).toString('base64');
    const unpack = text => { const bytes = Buffer.from(text, 'base64'); return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4); };
    const near = (a, b) => { let dot = 0, aa = 0, bb = 0; for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; } return dot / (Math.sqrt(aa * bb) || 1); };

    // The opening of a file, as text.
    async function openingOf(item) {
        const { cid, type } = item.file;
        if (type === 'application/pdf') {
            return withPdf(cid, async doc => {
                let text = '';
                for (let n = 1; n <= Math.min(16, doc.numPages) && text.length < 7000; n++) {
                    const page = (await (await doc.getPage(n)).getTextContent()).items.map(piece => piece.str).join(' ').replace(/\s+/g, ' ');
                    // A scan's first leaves are often marks and specks, not words.
                    if ((page.match(/[A-Za-z]{3,}/g) || []).length >= 8) text += page + '\n';
                }
                return `${doc.numPages} pages.\n${text.slice(0, 7000)}`;
            });
        }
        if (type.startsWith('text/') || type === 'application/json') return (await (await ipfs(`/cat?arg=${cid}&length=7000`)).text()).replace(/\s+/g, ' ');
        if (type.startsWith('image/')) {
            const thumb = await preview(cid, type);
            if (!thumb) return '';
            const picture = Buffer.from(await (await ipfs(`/cat?arg=${thumb}`)).arrayBuffer()).toString('base64');
            return 'What the picture shows: ' + (await ollama('/api/generate', { model: config.visionModel, stream: false, prompt: 'Describe this picture in two sentences.', images: [picture] })).response.trim();
        }
        return '';
    }
    const ENTRY = {
        type: 'object', required: ['title', 'author', 'year', 'category', 'topics', 'summary'],
        properties: {
            title: { type: 'string' }, author: { type: 'string' }, year: { type: 'integer' }, category: { type: 'string', enum: CATEGORIES },
            topics: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 6 }, summary: { type: 'string' },
        },
    };
    async function describe(item) {
        const opening = await openingOf(item).catch(() => '');
        const made = await think(
            'You catalogue files for a private library. From the file name, its folder and the opening text, write a catalogue entry. '
            + 'title: the work\'s proper title. author: the author\'s name, or "" if it is not stated. year: the year it was published or made, or 0 if unknown. '
            + `category: the one that fits best of: ${CATEGORIES.join('; ')}. topics: 2 to 6 short subjects the work itself is about (not other works it mentions). `
            + 'summary: two plain sentences on what it contains. The text may be a rough scan with stray marks; ignore them. '
            + 'Take the title from the work itself, not from the file name, whenever the text gives one. '
            + 'For a photo you are given a rough machine description that may be mistaken: keep the summary cautious and literal, '
            + 'and file a personal snapshot under Family and Personal if that category is offered. Reply in JSON.',
            `File name: ${item.name || item.file.name || item.title}\nFolder: ${item.folder || '(top)'}\nKind: ${item.file.type}\n\nOpening text:\n${opening || '(none could be read)'}`, ENTRY);
        const entry = {
            title: (item.file.type.startsWith('image/') ? item.title : String(made.title || item.title)).slice(0, 200), author: String(made.author || '').slice(0, 120),
            year: made.year >= 1000 && made.year <= 2100 ? made.year : null,
            category: CATEGORIES.includes(made.category) ? made.category : 'Other',
            topics: (Array.isArray(made.topics) ? made.topics : []).map(topic => String(topic).slice(0, 60)).slice(0, 6),
            summary: String(made.summary || '').slice(0, 600),
        };
        entry.vec = pack(await embed(`search_document: ${entry.title}. ${entry.author} ${entry.year || ''}. ${entry.category}. ${entry.topics.join(', ')}. ${entry.summary}`));
        return { ...entry, read: !!opening, model: config.model, at: new Date().toISOString() };
    }

    // One file at a time, in the background.
    later.catalogue = items => catalogue(items);
    const waiting = [], queued = new Set(), tried = new Map();
    let working = false;
    function catalogue(items) {
        if (!cataloguing) return;
        for (const item of items) {
            const cid = item.file?.cid;
            if (!cid || index[cid] || queued.has(cid) || (tried.get(cid) || 0) >= 2) continue;
            queued.add(cid);
            waiting.push(item);
        }
        if (working) return;
        working = true;
        (async () => {
            while (waiting.length) {
                const item = waiting.shift(), cid = item.file.cid;
                try { index[cid] = await describe(item); await saveIndex(); }
                catch (error) { tried.set(cid, (tried.get(cid) || 0) + 1); if (process.env.LIBRARY_DEBUG) console.log('not catalogued:', item.title, String(error?.message || error)); }
                queued.delete(cid);
            }
            working = false;
        })();
    }
    const placed = item => { const at = places()[item.did] || ''; const cut = at.lastIndexOf('/'); return { ...item, folder: cut < 0 ? '' : at.slice(0, cut), name: at.slice(cut + 1) }; };
    const shown = ({ vec, ...entry }) => entry;

    app.get('/library/index', needs('member'), async (req, res) => {
        try {
            const items = (await roomItems()).map(placed);
            catalogue(items);
            const entries = Object.fromEntries(items.filter(item => index[item.file?.cid]).map(item => [item.file.cid, shown(index[item.file.cid])]));
            res.json({ on: cataloguing, model: cataloguing ? config.model : null, pending: waiting.length + (working ? 1 : 0), categories: CATEGORIES, entries });
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    });

    // Write every entry again, for instance after changing the model.
    app.post('/library/index/rebuild', needs('admin'), async (req, res) => {
        try {
            if (!cataloguing) return fail(res, 409, 'This library has no catalogue model.');
            const items = (await roomItems()).map(placed);
            for (const item of items) if (item.file?.cid && !queued.has(item.file.cid)) { delete index[item.file.cid]; tried.delete(item.file.cid); }
            await saveIndex();
            catalogue(items);
            res.json({ pending: waiting.length + (working ? 1 : 0) });
        } catch (error) {
            fail(res, 502, String(error?.message || error));
        }
    });

    // Ask the library. The question is matched to the catalogue entries, and
    // the model answers from the closest ones only. It has the entries, not the
    // full text of the files.
    const ANSWER = { type: 'object', required: ['answer', 'used'], properties: { answer: { type: 'string' }, used: { type: 'array', items: { type: 'integer' } } } };
    app.post('/library/ask', json, needs('member'), async (req, res) => {
        try {
            if (!cataloguing) return fail(res, 409, 'This library has no catalogue model.');
            const question = String(req.body?.question || '').trim().slice(0, 500);
            if (!question) return fail(res, 400, 'Ask something.');
            const items = (await roomItems()).map(placed).filter(item => index[item.file?.cid]);
            if (!items.length) return res.json({ answer: 'Nothing in this library has been catalogued yet.', used: [], hits: [] });
            const asked = await embed(`search_query: ${question}`);
            const words = (question.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
            const ranked = items.map(item => {
                const entry = index[item.file.cid];
                const about = `${entry.title} ${entry.author} ${entry.topics.join(' ')} ${entry.category} ${item.name} ${item.folder}`.toLowerCase();
                // Mostly meaning, with a little for a word that is plainly there.
                return { item, entry, score: near(asked, unpack(entry.vec)) + 0.04 * words.filter(word => about.includes(word)).length };
            }).sort((a, b) => b.score - a.score).slice(0, 12);
            const listed = ranked.map(({ item, entry }, at) => `[${at + 1}] ${entry.title}${entry.author ? `, by ${entry.author}` : ''}${entry.year ? ` (${entry.year})` : ''}. Folder: ${item.folder || 'top'}. Category: ${entry.category}. Topics: ${entry.topics.join(', ')}. ${entry.summary}`).join('\n');
            const made = await think(
                'You are the librarian of a private library. Answer the question using only the catalogue entries given, which are the closest matches. '
                + 'Name the works that answer it by title (never by entry number), and say briefly why. If none of them fits, say so plainly. You have catalogue entries, not the full text, '
                + 'so do not invent details from inside the works. Keep the answer to a few sentences. Never mention entry numbers in the answer. In "used", give the numbers of the entries your answer relies on, or an empty list if none of them answers the question. Reply in JSON.',
                `Question: ${question}\n\nCatalogue entries:\n${listed}`, ANSWER);
            const used = [...new Set((Array.isArray(made.used) ? made.used : []).filter(n => Number.isInteger(n) && n >= 1 && n <= ranked.length))].map(n => ranked[n - 1].item.file.cid);
            res.json({ answer: String(made.answer || '').replace(/\s*[\[(]\d+[\])]/g, '').replace(/\s*These entries are [\d, and]+\./i, '').replace(/\s+/g, ' ').trim().slice(0, 2000), used, hits: ranked.map(hit => hit.item.file.cid) });
        } catch (error) {
            fail(res, 502, /timeout|aborted/i.test(String(error?.message)) ? 'The model took too long. Try again.' : String(error?.message || error));
        }
    });

    mountCatalogue(app, { config, needs, json, tickets, fail, ticketLife: TICKET_LIFE });

    app.use((req, res) => {
        if (process.env.LIBRARY_DEBUG) console.log('not passed on:', req.method, req.path);
        fail(res, 404, 'The door does not pass that on.');
    });

    // Forget what has run out.
    const sweep = setInterval(() => {
        const now = Date.now();
        for (const store of [nonces, sessions, tickets]) for (const [key, kept] of store) if (kept.until < now) store.delete(key);
    }, MINUTE);
    sweep.unref();

    return app;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    try { process.loadEnvFile?.('.env'); } catch { /* no .env file */ }
    const config = readConfig();
    const app = await createDoor(config);
    createServer(app).listen(config.port, () => console.log(`${config.name}: the door is open on port ${config.port}`));
}
