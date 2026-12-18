// Proof: can an item filed privately go public later and keep its DID?
//
// A throwaway identity files an item on the private node (registry `local`),
// changes it once, and then:
//   1. its signed history is exported from the private node,
//   2. replayed, unchanged, to a public node through the ordinary /did route
//      (no admin key on the public side),
//   3. its registry is changed from `local` to a public one,
//   4. other public nodes are asked whether they now know it.
//
//   PUBLIC_NODE    a public node (the identity is created here, on hyperswarm)
//   OTHER_NODES    comma-separated other public nodes to check for propagation
//   PRIVATE_NODE, PRIVATE_ADMIN_KEY   the private node
//
// It leaves one revoked throwaway identity and one revoked item on the public network.
import { randomBytes } from 'node:crypto';
import Keymaster from '@didcid/keymaster';
import WalletMemory from '@didcid/keymaster/wallet/json-memory';
import CipherNode from '@didcid/cipher/node';
import GatekeeperClient from '@didcid/clients/gatekeeper';

const PUBLIC = process.env.PUBLIC_NODE, PRIVATE = process.env.PRIVATE_NODE;
const OTHERS = (process.env.OTHER_NODES || '').split(',').map(s => s.trim()).filter(Boolean);
const REGISTRY = process.env.PUBLIC_REGISTRY || 'hyperswarm';
const wait = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (label, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'pass' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); };
const note = text => console.log(`      ${text}`);
const client = async url => { const g = new GatekeeperClient(); await g.connect({ url }); return g; };
const knows = async (g, did) => g.resolveDID(did).then(doc => doc?.didDocument?.id === did ? doc : null, () => null);
const post = async (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const pub = await client(PUBLIC), priv = await client(PRIVATE);
const wallet = new WalletMemory(), cipher = new CipherNode(), passphrase = randomBytes(24).toString('hex');
const kmPublic = new Keymaster({ gatekeeper: pub, wallet, cipher, passphrase });
await kmPublic.newWallet(undefined, true);
const kmPrivate = new Keymaster({ gatekeeper: priv, wallet, cipher, passphrase });

// A public identity, brought into the private node as the door does for members.
const me = await kmPublic.createId('prover', { registry: REGISTRY });
const admin = { 'x-archon-admin-key': process.env.PRIVATE_ADMIN_KEY };
await post(`${PRIVATE}/api/v1/dids/import`, await (await post(`${PUBLIC}/api/v1/dids/export`, { dids: [me] })).json(), admin);
await post(`${PRIVATE}/api/v1/events/process`, {}, admin);
check('the identity is known on the private node', !!(await knows(priv, me)));

// File an item privately, then change it, as the Library does.
const item = await kmPrivate.createAsset({ library: { v: 1, title: 'Private draft', note: 'filed privately first' } }, { registry: 'local' });
await wait(3000);
await kmPrivate.mergeData(item, { library: { v: 1, title: 'Private draft, revised', note: 'filed privately first' } });
const before = await knows(priv, item);
note(`item ${item}`);
note(`private copy: created ${before.didDocumentMetadata.created}, updated ${before.didDocumentMetadata.updated}, version ${before.didDocumentMetadata.versionSequence}, registry ${before.didDocumentRegistration.registry}`);
check('the public node does not know the item', !(await knows(pub, item)));
await wait(5000);

// 1 and 2: export the history and replay it to the public node.
const history = (await (await post(`${PRIVATE}/api/v1/dids/export`, { dids: [item] })).json())[0];
check('the private node exports the item\'s signed history', history?.length === 2, `${history?.length} events`);
let replayed = '';
for (const event of history) {
    try { await (event.operation.type === 'create' ? pub.createDID(event.operation) : pub.updateDID(event.operation)); }
    catch (error) { replayed += ` ${event.operation.type}: ${error?.message || error}`; }
}
const after = await knows(pub, item);
check('the public node accepts the same history, with no admin key', !!after && !replayed, replayed);
check('it is the same DID', after?.didDocument?.id === item);
check('its content matches', JSON.stringify(after?.didDocumentData) === JSON.stringify(before.didDocumentData));
check('the original dates are kept', after?.didDocumentMetadata?.created === before.didDocumentMetadata.created && after?.didDocumentMetadata?.updated === before.didDocumentMetadata.updated,
    `public: created ${after?.didDocumentMetadata?.created}, updated ${after?.didDocumentMetadata?.updated}`);
check('and the version count', String(after?.didDocumentMetadata?.versionSequence) === String(before.didDocumentMetadata.versionSequence));

// A changed history is not accepted.
const forged = structuredClone(history[1].operation);
forged.doc.didDocumentData.library.title = 'Forged';
check('a tampered update is refused', await pub.updateDID(forged).then(ok => !ok, () => true) && (await knows(pub, item)).didDocumentData.library.title === 'Private draft, revised');

// 3: change the registry on the public node.
const promoted = await kmPublic.changeRegistry(item, REGISTRY).catch(error => String(error?.message || error));
const now = await knows(pub, item);
check(`its registry changes from local to ${REGISTRY}`, promoted === true && now?.didDocumentRegistration?.registry === REGISTRY, `${promoted}`);
check('still the same DID, one version on', now?.didDocument?.id === item && Number(now?.didDocumentMetadata?.versionSequence) === Number(before.didDocumentMetadata.versionSequence) + 1);
check('still the original creation date', now?.didDocumentMetadata?.created === before.didDocumentMetadata.created);
const kept = await knows(priv, item);
note(`the private node's own copy is untouched: version ${kept.didDocumentMetadata.versionSequence}, registry ${kept.didDocumentRegistration.registry}`);

// 4: do other public nodes learn of it?
for (const url of OTHERS) {
    const other = await client(url).catch(() => null);
    let seen = null, seconds = 0;
    for (; other && seconds < 600 && !seen; seconds += 15) { seen = await knows(other, item); if (!seen) await wait(15000); }
    check(`${url} learns of it by itself`, !!seen, seen ? `after about ${seconds} s` : 'not within 10 minutes');
    if (seen) check(`  and shows the same history`, seen.didDocumentMetadata.created === before.didDocumentMetadata.created && seen.didDocumentData.library.title === 'Private draft, revised',
        `created ${seen.didDocumentMetadata.created}, version ${seen.didDocumentMetadata.versionSequence}, confirmed ${seen.didDocumentMetadata.confirmed}`);
}

// Tidy up: revoke the throwaway item and identity.
await kmPublic.revokeDID(item).catch(() => undefined);
await kmPublic.revokeDID(me).catch(() => undefined);
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
