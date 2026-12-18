// End-to-end test of the door against a running private node.
//   PUBLIC_NODE   a node where the test may create throwaway identities (local registry)
//   PRIVATE_NODE, PRIVATE_ADMIN_KEY, IPFS_API   the private node
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Keymaster from '@didcid/keymaster';
import WalletMemory from '@didcid/keymaster/wallet/json-memory';
import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import { createDoor } from '../src/door.mjs';

const PUBLIC = process.env.PUBLIC_NODE, PORT = 4261, DOOR = `http://127.0.0.1:${PORT}`;
let failed = 0;
const check = (label, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'pass' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const wait = ms => new Promise(r => setTimeout(r, ms));

// One wallet plays everyone, as the table's test wallets do.
const gatekeeper = new GatekeeperClient(); await gatekeeper.connect({ url: PUBLIC });
const wallet = new WalletMemory(), passphrase = randomBytes(24).toString('hex');
const km = new Keymaster({ gatekeeper, wallet, cipher: new CipherNode(), passphrase });
await km.newWallet(undefined, true);
const who = {};
for (const name of ['owner', 'mod', 'guest', 'stranger']) who[name] = await km.createId(name, { registry: 'local' });

// A Card Room as the table builds it: three nested groups.
await km.setCurrentId('owner');
const admins = await km.createGroup('admins', { registry: 'local' });
const moderators = await km.createGroup('moderators', { registry: 'local' });
const room = await km.createGroup('members', { registry: 'local' });
await km.mergeData(room, { cardRoom: { v: 1, name: 'Test library', moderators, admins } });
await km.addGroupMember(admins, who.owner);
await km.addGroupMember(moderators, admins);
await km.addGroupMember(room, moderators);
await km.addGroupMember(moderators, who.mod);
await km.addGroupMember(room, who.guest);

const app = await createDoor({
    port: PORT, name: 'Test library', room, publicNode: PUBLIC, privateNode: process.env.PRIVATE_NODE, adminKey: process.env.PRIVATE_ADMIN_KEY,
    ipfsApi: process.env.IPFS_API, ollama: process.env.OLLAMA || '', model: 'qwen3:8b', embedModel: 'nomic-embed-text', visionModel: 'moondream', indexPath: join(tmpdir(), `door-index-${Date.now()}.json`), origins: ['http://localhost:4250'], statePath: join(tmpdir(), `door-${Date.now()}.json`), recheckMs: 3000,
});
const server = createServer(app); await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const call = async (path, { token, ...init } = {}) => fetch(DOOR + path, { ...init, headers: { ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
async function login(name, signAs = name) {
    const start = await (await call('/library/login/start', { method: 'POST', body: JSON.stringify({ did: who[name] }) })).json();
    await km.setCurrentId(signAs);
    const signed = await km.addProof(start.sign);
    const done = await call('/library/login/finish', { method: 'POST', body: JSON.stringify({ signed }) });
    return { status: done.status, signed, ...(await done.json()) };
}

check('status is open to all', (await (await call('/library/status')).json()).room === room);
check('stranger is turned away', (await login('stranger')).status === 403);
check('signing as someone else is refused', (await login('mod', 'guest')).status === 401);
const guest = await login('guest');
check('member signs in', guest.level === 'member', guest.error);
check('a used sign-in cannot be replayed', (await call('/library/login/finish', { method: 'POST', body: JSON.stringify({ signed: guest.signed }) })).status === 401);
const mod = await login('mod');
check('moderator signs in', mod.level === 'moderator', mod.error);
const owner = await login('owner');
check('owner signs in', owner.level === 'owner', owner.error);
check('no session, no node', (await call(`/api/v1/did/${who.mod}`)).status === 401);
check('admin routes are not passed on', (await call('/api/v1/dids/export', { token: owner.token, method: 'POST', body: '{}' })).status === 404);

// A member's own Keymaster, pointed at the private node through the door.
async function through(token) {
    const client = new GatekeeperClient();
    client.addCustomHeader('authorization', `Bearer ${token}`);
    await client.connect({ url: DOOR });
    return new Keymaster({ gatekeeper: client, wallet, cipher: new CipherNode(), passphrase });
}
const file = randomBytes(3 * 1024 * 1024 + 123);
check('member cannot upload', (await call('/library/files', { token: guest.token, method: 'POST', body: file })).status === 403);
const up = await (await call('/library/files', { token: mod.token, method: 'POST', body: file })).json();
check('moderator uploads 3 MB', !!up.cid && up.bytes === file.length, `${up.cid?.slice(0, 16)}… ${up.bytes} bytes`);

await km.setCurrentId('mod');
const kmMod = await through(mod.token);
const item = await kmMod.createAsset({ library: { v: 1, room, kind: 'photo', title: 'Beach', file: { cid: up.cid, bytes: up.bytes, type: 'image/jpeg' } } }, { registry: 'local' }).catch(e => String(e?.message || e));
check('moderator files an item with their own wallet', String(item).startsWith('did:'), String(item).slice(0, 60));
await km.setCurrentId('guest');
const kmGuest = await through(guest.token);
const refused = await kmGuest.createAsset({ library: { v: 1, room, kind: 'photo', title: 'Nope' } }, { registry: 'local' }).then(() => 'accepted', e => String(e?.message || e?.error || e));
check('member cannot file an item', refused !== 'accepted', refused.slice(0, 60));
const seen = await kmGuest.resolveDID(item).catch(() => null);
check('member reads the item through the door', seen?.didDocumentData?.library?.title === 'Beach' && seen.didDocument.controller === who.mod);
check('the public node has never heard of it', await gatekeeper.resolveDID(item).then(d => !d?.didDocument?.id || !!d.didResolutionMetadata?.error, () => true));

const items = await (await call('/library/items', { token: guest.token })).json();
check('the item is on the shelf', items.length === 1 && items[0].did === item && items[0].by === who.mod);

const whole = Buffer.from(await (await call(`/library/files/${up.cid}`, { token: guest.token })).arrayBuffer());
check('member reads the whole file back', sha(whole) === sha(file));
const part = await call(`/library/files/${up.cid}`, { token: guest.token, headers: { range: 'bytes=1000000-1999999' } });
const partBytes = Buffer.from(await part.arrayBuffer());
check('seeking returns just that part', part.status === 206 && part.headers.get('content-range') === `bytes 1000000-1999999/${file.length}` && partBytes.equals(file.subarray(1000000, 2000000)));
const tail = await call(`/library/files/${up.cid}`, { token: guest.token, headers: { range: 'bytes=-500' } });
check('the last 500 bytes', tail.status === 206 && Buffer.from(await tail.arrayBuffer()).equals(file.subarray(file.length - 500)));
check('no session, no file', (await call(`/library/files/${up.cid}`)).status === 401);
const ticket = await (await call(`/library/files/${up.cid}/ticket`, { token: guest.token, method: 'POST' })).json();
check('a player link works without a session', sha(Buffer.from(await (await call(ticket.path)).arrayBuffer())) === sha(file));
check('a player link is for one file only', (await call(ticket.path.replace(up.cid, 'bafkqaaa'))).status === 401);

// Previews: drawn by the door, kept on the private node.
{
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const canvas = createCanvas(1600, 900);
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#3b6fd1'; ctx.fillRect(0, 0, 1600, 900);
    const put = async bytes => (await (await call('/library/files', { token: mod.token, method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes })).json()).cid;
    const png = await put(await canvas.encode('png'));
    const text = 'BT /F1 28 Tf 40 500 Td (Library preview test page) Tj 0 -40 Td (with enough words on it to read) Tj ET';
    const parts = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    let pdf = '%PDF-1.4\n'; const at = [];
    parts.forEach((part, i) => { at.push(pdf.length); pdf += `${i + 1} 0 obj\n${part}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 6\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const book = await put(Buffer.from(pdf, 'latin1'));
    const thumb = async (cid, type, token = guest.token) => call(`/library/thumbs/${cid}?type=${encodeURIComponent(type)}`, { token });
    const small = await thumb(png, 'image/png');
    const drawn = small.ok ? await loadImage(Buffer.from(await small.arrayBuffer())) : null;
    check('a photo gets a small preview', drawn?.width === 480 && drawn.height === 270, `${small.status}`);
    const page = await thumb(book, 'application/pdf');
    const leaf = page.ok ? await loadImage(Buffer.from(await page.arrayBuffer())) : null;
    check('a PDF gets a preview of its page', leaf?.width === 480 && leaf.height > 500, `${page.status} ${page.ok ? '' : await page.text()}`);
    check('no preview without a session', (await thumb(png, 'image/png', '')).status === 401);
    check('a file that is not a picture has none', (await thumb(up.cid, 'image/jpeg')).status === 404);

    // The catalogue and the Ask box need a local Ollama; skipped without one.
    if (process.env.OLLAMA) {
        const filed = await kmMod.createAsset({ library: { v: 1, room, kind: 'file', title: 'Preview', file: { cid: book, bytes: pdf.length, type: 'application/pdf', name: 'preview.pdf' } } }, { registry: 'local' });
        await call('/library/items', { token: guest.token });
        let seen = {};
        for (let n = 0; n < 60 && !(seen.entries?.[book]); n++) { await wait(2000); seen = await (await call('/library/index', { token: guest.token })).json(); }
        const entry = seen.entries?.[book];
        check('a file is catalogued by the local model', !!entry?.summary && seen.categories.includes(entry.category) && !('vec' in entry), JSON.stringify(entry || seen).slice(0, 200));
        const asked = await (await call('/library/ask', { token: guest.token, method: 'POST', body: JSON.stringify({ question: 'Is there a test page for library previews?' }) })).json();
        check('a question is answered from the catalogue', !!asked.answer && asked.hits?.includes(book), JSON.stringify(asked).slice(0, 200));
        check('a member cannot rebuild the catalogue', (await call('/library/index/rebuild', { token: guest.token, method: 'POST' })).status === 403);
        await kmMod.revokeDID(filed);
    }
}

// Folders: real IPFS directories, arranged by the door.
const post = (path, token, body) => call(path, { token, method: 'POST', body: JSON.stringify(body) });
const tree = async token => (await call('/library/tree', { token })).json();
const itemsOf = async token => (await call('/library/items', { token })).json();
const root = `/library/${room.split(':').pop()}`;
const ls = async path => ((await (await fetch(`${process.env.IPFS_API}/files/ls?arg=${encodeURIComponent(root + path)}&long=true`, { method: 'POST' })).json()).Entries || []);
check('a new item sits at the root of the tree', (await itemsOf(guest.token))[0].folder === '' && (await ls('')).some(entry => entry.Hash === up.cid));
const before = (await tree(guest.token)).cid;
check('a member cannot make a folder', (await post('/library/folders', guest.token, { path: 'Holidays' })).status === 403);
check('a moderator makes nested folders', (await post('/library/folders', mod.token, { path: 'Holidays/2025' })).status === 200 && (await tree(guest.token)).folders.join() === 'Holidays,Holidays/2025');
check('a name that climbs out is refused', (await post('/library/folders', mod.token, { path: '../outside' })).status === 400);
check('a member cannot move an item', (await post('/library/move', guest.token, { item, to: 'Holidays/2025' })).status === 403);
check('a moderator moves the item into a folder', (await post('/library/move', mod.token, { item, to: 'Holidays/2025' })).status === 200 && (await itemsOf(guest.token))[0].folder === 'Holidays/2025');
check('the folder is a real IPFS directory holding the file', (await ls('/Holidays/2025')).some(entry => entry.Hash === up.cid) && !(await ls('')).some(entry => entry.Hash === up.cid));
check('the tree has a new CID', (await tree(guest.token)).cid !== before);
check('a folder is renamed and its items follow', (await post('/library/move', mod.token, { folder: 'Holidays/2025', to: 'Holidays', name: 'Summer' })).status === 200 && (await itemsOf(guest.token))[0].folder === 'Holidays/Summer');
check("a folder can't go inside itself", (await post('/library/move', mod.token, { folder: 'Holidays', to: 'Holidays/Summer' })).status === 400);
check('a folder with something in it cannot be removed', (await call('/library/folders?path=Holidays', { token: mod.token, method: 'DELETE' })).status === 409);
await post('/library/folders', mod.token, { path: 'Empty' });
check('an empty folder can', (await call('/library/folders?path=Empty', { token: mod.token, method: 'DELETE' })).status === 200 && !(await tree(guest.token)).folders.includes('Empty'));

const shelfName = (token, name) => call('/library/collections', { token, method: 'POST', body: JSON.stringify({ name }) });
check('a member cannot name a collection', (await shelfName(guest.token, 'Summer')).status === 403);
check('a moderator names one and members see it', (await shelfName(mod.token, 'Summer')).status === 200 && (await (await call('/library/collections', { token: guest.token })).json()).join() === 'Summer');

// Moving the library to another Card Room.
await km.setCurrentId('mod');
const modsAdmins = await km.createGroup('a2', { registry: 'local' }), modsMods = await km.createGroup('m2', { registry: 'local' }), modsRoom = await km.createGroup('r2', { registry: 'local' });
await km.mergeData(modsRoom, { cardRoom: { v: 1, name: "Mod's room", moderators: modsMods, admins: modsAdmins } });
await km.setCurrentId('owner');
const admins2 = await km.createGroup('admins2', { registry: 'local' }), moderators2 = await km.createGroup('moderators2', { registry: 'local' }), room2 = await km.createGroup('members2', { registry: 'local' });
await km.mergeData(room2, { cardRoom: { v: 1, name: 'Second room', moderators: moderators2, admins: admins2 } });
await km.addGroupMember(moderators2, admins2);
await km.addGroupMember(room2, moderators2);
const move = (token, to) => call('/library/room', { token, method: 'POST', body: JSON.stringify({ room: to }) });
check('a moderator cannot move the library', (await move(mod.token, room2)).status === 403);
check('the owner cannot move it to a room someone else owns', (await move(owner.token, modsRoom)).status === 403);
check('nor to something that is not a Card Room', (await move(owner.token, admins2)).status === 400);
check('the owner moves it to a room they own', (await move(owner.token, room2)).status === 200 && (await (await call('/library/status')).json()).room === room2);
check('collections belong to their room', (await (await call('/library/collections', { token: owner.token })).json()).length === 0);
check('the owner stays signed in, with empty shelves', (await (await call('/library/items', { token: owner.token })).json()).length === 0);
check('everyone else is signed out', (await call('/library/me', { token: guest.token })).status === 401);
check('a member of the old room has no seat in the new one', (await login('guest')).status === 403);
check('an old player link stops working', (await call(ticket.path)).status === 401);
check('the owner moves it back and the shelves return', (await move(owner.token, room)).status === 200 && (await (await call('/library/items', { token: owner.token })).json()).length === 1);
Object.assign(guest, await login('guest'));
check('the member signs in again', guest.level === 'member', guest.error);

check('member cannot take an item off the shelf', (await call(`/library/items/${item}`, { token: guest.token, method: 'DELETE' })).status === 403);
check('owner takes it off the shelf', (await call(`/library/items/${item}`, { token: owner.token, method: 'DELETE' })).status === 200 && (await (await call('/library/items', { token: guest.token })).json()).length === 0);
check('and it leaves the tree', (await ls('/Holidays/Summer')).length === 0);

// The owner takes the guest's seat away on the public network.
await km.setCurrentId('owner');
await km.removeGroupMember(room, who.guest);
await wait(3500);
check('an unseated member is shut out without signing out', (await call('/library/me', { token: guest.token })).status === 401);
check('and cannot sign back in', (await login('guest')).status === 403);

server.close();
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
