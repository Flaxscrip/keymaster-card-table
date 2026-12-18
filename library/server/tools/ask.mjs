// Sign in to a Library from the command line and look at its catalogue or ask it something.
//
//   ARCHON_PASSPHRASE=… node tools/ask.mjs --wallet w.json --door http://localhost:4260 --node http://flaxlap.local:4222 [--id Name] [--ask "question"]
//
// Without --ask it prints how far the cataloguing has got. The wallet file is only read.
import { readFile } from 'node:fs/promises';
import Keymaster from '@didcid/keymaster';
import WalletMemory from '@didcid/keymaster/wallet/json-memory';
import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';

const argv = process.argv.slice(2), args = {};
for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1];
const DOOR = args.door.replace(/\/+$/, '');
const wallet = new WalletMemory();
await wallet.saveWallet(JSON.parse(await readFile(args.wallet, 'utf8')), true);
const node = new GatekeeperClient();
await node.connect({ url: args.node });
const km = new Keymaster({ gatekeeper: node, wallet, cipher: new CipherNode(), passphrase: process.env.ARCHON_PASSPHRASE });
if (args.id) await km.setCurrentId(args.id);
const me = (await km.resolveDID(await km.getCurrentId())).didDocument.id;
let token = '';
const call = async (path, body) => {
    const answer = await fetch(DOOR + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    if (!answer.ok) throw new Error((await answer.json().catch(() => null))?.error || `the door answered ${answer.status}`);
    return answer.json();
};
const start = await call('/library/login/start', { did: me });
token = (await call('/library/login/finish', { signed: await km.addProof(start.sign) })).token;
const items = await call('/library/items');
const seen = await call('/library/index');
const done = Object.keys(seen.entries).length;
if (args.ask) {
    const t = Date.now(), got = await call('/library/ask', { question: args.ask });
    const title = cid => seen.entries[cid]?.title || cid;
    console.log(`Q: ${args.ask}\nA: ${got.answer}\n   relies on: ${got.used.map(title).join(' | ') || '(none)'}\n   (${((Date.now() - t) / 1000).toFixed(1)} s)`);
} else {
    console.log(`${items.length} items, ${done} catalogued, ${seen.pending} waiting, model ${seen.model}`);
    const by = {};
    for (const entry of Object.values(seen.entries)) by[entry.category] = (by[entry.category] || 0) + 1;
    console.log(Object.entries(by).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${n} ${name}`).join(', '));
    if (args.show) for (const entry of Object.values(seen.entries).slice(0, Number(args.show))) console.log(JSON.stringify(entry));
}
await call('/library/logout', {});
