// Add a folder of files to a Library from the command line, as one identity.
//
// The identity signs in to the door the same way the table does (it signs a
// one-time number) and files each item itself, signed with its own key. It
// needs a seat of moderator or above in the library's Card Room.
//
//   ARCHON_PASSPHRASE=… node tools/add-folder.mjs \
//       --wallet ~/wallets/me/wallet.json --door http://localhost:4260 \
//       --node http://flaxlap.local:4222 --from "/path/to/folder" --to "Engineering" [--id Name]
//
// The wallet file is only read: it is copied into memory and never written
// back, so the private items don't end up in the wallet's own list. Files
// already in the library folder under the same name are skipped, so a run that
// stopped can be started again.
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import Keymaster from '@didcid/keymaster';
import WalletMemory from '@didcid/keymaster/wallet/json-memory';
import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';

const args = Object.fromEntries(process.argv.slice(2).join('\n').split(/^--/m).filter(Boolean).map(part => {
    const [name, ...rest] = part.trim().split('\n');
    return [name, rest.join(' ')];
}));
for (const need of ['wallet', 'door', 'node', 'from']) if (!args[need]) { console.error(`Missing --${need}`); process.exit(2); }
const passphrase = process.env.ARCHON_PASSPHRASE;
if (!passphrase) { console.error('Set ARCHON_PASSPHRASE'); process.exit(2); }
const DOOR = args.door.replace(/\/+$/, ''), into = (args.to || '').split('/').map(p => p.trim()).filter(Boolean).join('/');

const TYPES = {
    pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', epub: 'application/epub+zip', zip: 'application/zip',
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg',
};
const kindOf = type => type.startsWith('image/') ? 'photo' : type.startsWith('video/') ? 'film' : type.startsWith('audio/') ? 'track' : 'file';
const titleOf = name => { const t = basename(name, extname(name)).replace(/[_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

// The wallet, in memory only.
const wallet = new WalletMemory();
await wallet.saveWallet(JSON.parse(await readFile(args.wallet, 'utf8')), true);
const cipher = new CipherNode();
const publicNode = new GatekeeperClient();
await publicNode.connect({ url: args.node });
const km = new Keymaster({ gatekeeper: publicNode, wallet, cipher, passphrase });
if (args.id) await km.setCurrentId(args.id);
const me = (await km.resolveDID(await km.getCurrentId())).didDocument.id;

// Sign in.
let token = '';
const call = async (path, init = {}) => {
    const answer = await fetch(DOOR + path, { ...init, headers: { ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
    if (!answer.ok) throw new Error((await answer.json().catch(() => null))?.error || `the door answered ${answer.status}`);
    return answer.json();
};
const post = (path, body) => call(path, { method: 'POST', body: JSON.stringify(body) });
const info = await call('/library/status');
const start = await post('/library/login/start', { did: me });
const done = await post('/library/login/finish', { signed: await km.addProof(start.sign) });
token = done.token;
console.log(`Signed in to ${info.name} as ${await km.getCurrentId()} (${done.level})`);

// The same wallet, pointed at the private node through the door.
const door = new GatekeeperClient();
door.addCustomHeader('authorization', `Bearer ${token}`);
await door.connect({ url: DOOR });
const inside = new Keymaster({ gatekeeper: door, wallet, cipher, passphrase });

// What to add.
const found = [];
const walk = async (dir, folder) => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory()) await walk(join(dir, entry.name), folder ? `${folder}/${entry.name}` : entry.name);
        else if (entry.isFile()) found.push({ path: join(dir, entry.name), folder, name: entry.name });
    }
};
await walk(args.from, into);
const have = new Set((await call('/library/items')).map(item => `${item.folder}/${item.name}`));
const todo = found.filter(file => !have.has(`${file.folder}/${file.name}`));
console.log(`${found.length} files found, ${found.length - todo.length} already in the library, ${todo.length} to add`);

let added = 0, failed = 0, bytes = 0;
for (const [at, file] of todo.entries()) {
    try {
        const size = (await stat(file.path)).size;
        const type = TYPES[extname(file.name).slice(1).toLowerCase()] || 'application/octet-stream';
        const stored = await call('/library/files', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Readable.toWeb(createReadStream(file.path)), duplex: 'half' });
        if (stored.bytes != null && Math.abs(stored.bytes - size) > 0) throw new Error(`stored ${stored.bytes} bytes of ${size}`);
        const did = await inside.createAsset({
            library: { v: 1, room: info.room, kind: kindOf(type), title: titleOf(file.name), file: { cid: stored.cid, bytes: size, type, name: file.name } },
        }, { registry: 'local' });
        await post('/library/move', { item: did, to: file.folder });
        added++; bytes += size;
        console.log(`${at + 1}/${todo.length}  ${file.folder ? file.folder + '/' : ''}${file.name}  ${(size / 1e6).toFixed(1)} MB`);
    } catch (error) {
        failed++;
        console.log(`${at + 1}/${todo.length}  FAILED ${file.name}: ${error?.message || error}`);
    }
}
await post('/library/logout', {}).catch(() => undefined);
console.log(`Done: ${added} added (${(bytes / 1e6).toFixed(0)} MB), ${failed} failed`);
process.exit(failed ? 1 : 0);
