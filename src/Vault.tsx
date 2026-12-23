// The vault zone: strongboxes.
//
// A strongbox is a Keymaster vault: files sealed for its owner and the people
// the owner gave a key to. It is the private counterpart of the album, whose
// cards anyone holding the DID can read. Only the owner can put things in or
// hand out keys. The wallet knows a strongbox by its alias, so a box someone
// shared is kept the same way as one of your own.
import { useEffect, useRef, useState } from 'react';
import { Buffer } from 'buffer';
import { Strongbox, useGame } from './game';
import { shortDid } from './crest';
import { sleeveFiles } from './Album';
import { cardFile } from './Mail';
import { openWallet } from './wallet';

function size(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function keysLabel(box: Strongbox): string {
    if (!box.mine) return 'shared';
    return box.holders.length ? `${box.holders.length + 1} keys` : 'just me';
}

// What sits in the vault zone on the felt.
export default function VaultZone() {
    const g = useGame();
    return (
        <div className="stack-list shelf">
            <button className="safe-door" onClick={() => g.setLift({ kind: 'safe' })}>
                <strong>The safe</strong>
                <span>Phrase, backup</span>
            </button>
            {g.data.boxes.map(box => (
                <button
                    key={box.did}
                    className={`strongbox ${box.mine ? '' : 'shared'} ${g.box === box.did ? 'open' : ''}`}
                    aria-pressed={g.box === box.did}
                    onClick={() => g.box === box.did ? g.closeBox() : g.setLift({ kind: 'box', did: box.did })}
                    aria-label={`Strongbox ${box.name}, ${box.items.length} items, ${keysLabel(box)}`}
                >
                    <strong>{box.name}</strong>
                    <span>{box.locked ? 'locked' : `${box.items.length} · ${keysLabel(box)}`}</span>
                </button>
            ))}
            <button className="ghost" onClick={() => g.setLift({ kind: 'newBox' })}>New strongbox</button>
        </div>
    );
}

export function NewBoxSlip() {
    const g = useGame();
    const { km, data } = g;
    const [name, setName] = useState('');
    const [secret, setSecret] = useState(false);
    const [local, setLocal] = useState(false);
    const [problem, setProblem] = useState('');

    async function make() {
        const label = name.trim();
        if (!label) return setProblem('Give the strongbox a name.');
        if ((await km.listAliases())[label]) {
            return setProblem('Something in this wallet already has that name.');
        }
        const did = await g.run('Building the strongbox…', async () => {
            const made = await km.createVault({ secretMembers: secret, ...(local ? { registry: 'local' } : {}) } as any);
            await km.addAlias(label, made);
            return made;
        });
        if (did) g.setLift({ kind: 'box', did });
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); make(); }}>
            <h2>New strongbox</h2>
            <label>Name
                <input value={name} onChange={e => { setName(e.target.value); setProblem(''); }} placeholder="Family papers" autoFocus />
            </label>
            <label className="tick">
                <input type="checkbox" checked={secret} onChange={e => setSecret(e.target.checked)} />
                Hide who holds keys from the other key holders
            </label>
            {data.registries.includes('local') && (
                <label className="tick">
                    <input type="checkbox" checked={local} onChange={e => setLocal(e.target.checked)} />
                    Keep on this node only (can't be shared with players at other nodes)
                </label>
            )}
            <span className="hint">What you put in is sealed. Only you and the people you give a key to can open it.</span>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Build it</button>
            </div>
        </form>
    );
}

// A strongbox opened on the felt: what's sealed inside lies out as cards.
export function BoxTable({ did }: { did: string }) {
    const g = useGame();
    const { km, data } = g;
    const box = data.boxes.find(b => b.did === did);
    const picker = useRef<HTMLInputElement>(null);
    const [cards, setCards] = useState<string[]>([]);
    const [giving, setGiving] = useState('');
    const [find, setFind] = useState('');
    if (!box) return null;

    const album = data.assets.filter(a => !a.away);
    const players = [
        ...data.contacts.map(c => ({ name: c.name, did: c.did })),
        ...data.ids.filter(id => !id.current && !id.away).map(id => ({ name: id.name, did: id.did })),
    ].filter(p => !box.holders.includes(p.did));

    async function putIn(files: File[]) {
        if (!files.length) return;
        const ok = await g.run('Sealing them in…', async () => {
            for (const file of files) {
                await km.addVaultItem(did, file.name, Buffer.from(await file.arrayBuffer()));
            }
            return true;
        });
        if (ok) g.note(`${files.length === 1 ? files[0].name : `${files.length} items`} sealed in ${box!.name}`);
    }

    async function putCards() {
        const picked = album.filter(a => cards.includes(a.did));
        const files = await g.run('Copying the cards…', () => Promise.all(picked.map(cardFile)), false);
        if (files) {
            await putIn(files);
            setCards([]);
        }
    }

    async function fileOf(name: string): Promise<File | null> {
        const bytes = await km.getVaultItem(did, name);
        const type = box!.items.find(i => i.name === name)?.type || 'application/octet-stream';
        return bytes ? new File([new Uint8Array(bytes)], name, { type }) : null;
    }

    async function sleeve() {
        if (!(await g.ask("Sleeve copies of the files in this strongbox in your album? Logins stay sealed. The strongbox is sealed, but album cards aren't: anyone with a card's DID can read it.", 'Sleeve copies'))) return;
        const files = await g.run('Taking copies…', async () => {
            // Logins never leave the strongbox this way: album cards aren't sealed.
            const all = await Promise.all(box!.items.filter(i => !i.name.endsWith(LOGIN_EXT)).map(i => fileOf(i.name)));
            return all.filter(Boolean) as File[];
        }, false);
        if (files?.length && await sleeveFiles(g, files)) g.setLift({ kind: 'album' });
    }

    async function give() {
        if (!giving) return;
        const who = g.nameOf(giving) || shortDid(giving);
        const ok = await g.run('Cutting a key…', () => km.addVaultMember(did, giving));
        if (ok) {
            setGiving('');
            g.note(`${who} has a key. Hand them the strongbox's DID so they can find it.`);
        }
    }

    async function takeKey(holder: string) {
        const who = g.nameOf(holder) || shortDid(holder);
        if (await g.ask(`Take back ${who}'s key? They can no longer open this strongbox. Copies they already took out stay with them.`, 'Take it back')) {
            await g.run('Taking the key back…', () => km.removeVaultMember(did, holder));
        }
    }

    async function rename() {
        const next = window.prompt('New name for this strongbox', box!.name)?.trim();
        if (!next || next === box!.name) return;
        await g.run('Renaming…', async () => {
            await km.addAlias(next, did);
            await km.removeAlias(box!.name);
        });
    }

    async function remove() {
        if (box!.mine) {
            if (!(await g.ask(`Destroy ${box!.name}? The strongbox is revoked for everyone and what's inside can't be opened again.`, 'Destroy'))) return;
            const ok = await g.run('Destroying…', async () => {
                await km.revokeDID(did);
                await km.removeAlias(box!.name);
                return true;
            });
            if (ok) g.closeBox();
        } else {
            if (!(await g.ask(`Forget ${box!.name}? It leaves your table. You keep your key and can read its DID again later.`, 'Forget'))) return;
            const ok = await g.run('Forgetting…', () => km.removeAlias(box!.name));
            if (ok) g.closeBox();
        }
    }

    return (
        <section className={`album box-table ${box.mine ? '' : 'shared'}`} style={{ gridRow: 'show-start / hand-end', gridColumn: 'show-start / show-end' }} aria-label={`Strongbox ${box.name}`}>
            <nav className="album-tabs" aria-label="Key holders">
                <span className="hint">Key holders{box.secret ? ' (hidden from each other)' : ''}</span>
                {!box.locked && <span className="holder">{box.mine ? 'You (owner)' : `${g.nameOf(box.owner) || shortDid(box.owner)} (owner)`}</span>}
                {box.holders.map(holder => (
                    <span className="holder" key={holder}>
                        {holder === data.me!.did ? 'You' : g.nameOf(holder) || shortDid(holder)}
                        {box.mine && <button className="quiet" aria-label={`Take back the key from ${g.nameOf(holder) || shortDid(holder)}`} onClick={() => takeKey(holder)}>×</button>}
                    </span>
                ))}
                {!box.mine && !box.holders.length && !box.locked && <span className="hint">The owner keeps the list hidden.</span>}
                {box.mine && (
                    <>
                        <hr />
                        <select aria-label="Give a key to" value={giving} onChange={e => setGiving(e.target.value)}>
                            <option value="">Give a key to…</option>
                            {players.map(p => <option key={p.did} value={p.did}>{p.name}</option>)}
                        </select>
                        <button disabled={!giving} onClick={give}>Give a key</button>
                    </>
                )}
            </nav>

            <section className="album-page">
                <header>
                    <h2>{box.name}</h2>
                    <span className="hint">
                        {box.locked ? 'Locked' : `Sealed · ${box.items.length} ${box.items.length === 1 ? 'item' : 'items'}`}
                        {!box.mine && ` · shared by ${g.nameOf(box.owner) || shortDid(box.owner)}, who alone can put things in`}
                    </span>
                </header>
                {box.locked && <p className="problem">The identity in your seat doesn't hold a key to this strongbox.</p>}
                {box.items.length > 6 && <input className="find" type="search" aria-label="Find in this strongbox" value={find} onChange={e => setFind(e.target.value)} placeholder="Find a card…" />}
                <div className="pockets">
                    {box.items.filter(item => !find.trim() || titleOf(item.name).toLowerCase().includes(find.trim().toLowerCase())).map(item => (
                        <button key={item.name} className="pocket" onClick={() => g.setLift({ kind: 'boxItem', did, name: item.name })} aria-label={`Sealed item, ${item.name}, ${size(item.bytes)}`}>
                            <ItemFace name={item.name} type={item.type} bytes={item.bytes} />
                        </button>
                    ))}
                    {box.mine && <button className="pocket empty" onClick={() => g.setLift({ kind: 'login', did })}>Write a login</button>}
                    {box.mine && <button className="pocket empty" onClick={() => picker.current?.click()}>Put files in</button>}
                    {!box.mine && !box.locked && !box.items.length && <p className="hint">Empty.</p>}
                </div>
                <input ref={picker} type="file" multiple hidden onChange={e => {
                    const files = Array.from(e.target.files || []);
                    e.target.value = '';
                    putIn(files);
                }} />
                {box.mine && album.length > 0 && (
                    <details className="clip-cards">
                        <summary>Put album cards in{cards.length ? ` (${cards.length})` : ''}</summary>
                        <div className="tick-grid">
                            {album.map(card => (
                                <label className="tick" key={card.did}>
                                    <input type="checkbox" checked={cards.includes(card.did)} onChange={e => setCards(list => e.target.checked ? [...list, card.did] : list.filter(d => d !== card.did))} />
                                    {card.name}
                                </label>
                            ))}
                        </div>
                        <span className="hint">A sealed copy goes in. The album card stays where it is, and stays readable by anyone with its DID.</span>
                        <div className="row"><button disabled={!cards.length} onClick={putCards}>Seal copies in</button></div>
                    </details>
                )}
                <footer>
                    {box.items.some(i => !i.name.endsWith(LOGIN_EXT)) && <button onClick={sleeve}>Sleeve copies in album</button>}
                    <button onClick={() => g.copy(did, 'Strongbox DID')}>Copy DID</button>
                    <button onClick={rename}>Rename</button>
                    <button className="danger" onClick={remove}>{box.mine ? 'Destroy' : 'Forget'}</button>
                    <span className="hint" />
                    <button onClick={g.closeBox}>Close strongbox</button>
                </footer>
            </section>
        </section>
    );
}

// A login is a sealed item like any other: a small JSON file whose name ends in
// ".login". Keymaster has no password type; this is the table's own convention.
const LOGIN_EXT = '.login';
interface Login { site: string; user: string; password: string; notes: string }
const titleOf = (name: string) => name.endsWith(LOGIN_EXT) ? name.slice(0, -LOGIN_EXT.length) : name;

function newPassword(): string {
    const letters = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!#$%&*+-=?@';
    const picks = crypto.getRandomValues(new Uint32Array(20));
    return Array.from(picks, n => letters[n % letters.length]).join('');
}

// What kind of thing a sealed item is, judged by its type and its name.
type ItemKind = 'login' | 'picture' | 'text' | 'pdf' | 'sound' | 'film' | 'data' | 'file';
function kindOf(name: string, type?: string): ItemKind {
    if (name.endsWith(LOGIN_EXT)) return 'login';
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
    const mime = type || '';
    if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return 'picture';
    if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (mime.startsWith('audio/')) return 'sound';
    if (mime.startsWith('video/')) return 'film';
    if (mime === 'application/json' || ['json', 'csv', 'yaml', 'yml', 'xml'].includes(ext)) return 'data';
    if (mime.startsWith('text/') || ['txt', 'md', 'log'].includes(ext)) return 'text';
    return 'file';
}
const KIND_NAME: Record<ItemKind, string> = { login: 'Login', picture: 'Picture', text: 'Text', pdf: 'PDF', sound: 'Sound', film: 'Film', data: 'Data', file: 'File' };

// The mark in the middle of a sealed card.
function ItemIcon({ kind }: { kind: ItemKind }) {
    const page = <path d="M7 3h7l4 4v14H7z M14 3v4h4" />;
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            {kind === 'login' && <><circle cx="8" cy="12" r="4" /><path d="M12 12h9M18 12v3M21 12v2.5" /></>}
            {kind === 'picture' && <><rect x="3.5" y="5" width="17" height="14" rx="1.5" /><circle cx="9" cy="10" r="1.6" /><path d="M4 17l5-4.5 3.5 3 3-2.5 4.5 4" /></>}
            {kind === 'text' && <>{page}<path d="M9.5 11h6M9.5 14h6M9.5 17h4" /></>}
            {kind === 'pdf' && <>{page}<path d="M9.5 16.5c2-1 3-3.5 3-5.5 0 2.500 1.500 4.500 3.500 5-2.500 0-4.500.2-6.500.5z" /></>}
            {kind === 'data' && <><ellipse cx="12" cy="6.5" rx="6.5" ry="2.5" /><path d="M5.500 6.500v11c0 1.400 2.900 2.500 6.500 2.500s6.500-1.100 6.500-2.500v-11M5.500 12c0 1.400 2.900 2.500 6.500 2.500s6.500-1.100 6.500-2.500" /></>}
            {kind === 'sound' && <><path d="M9 17V6l9-2v11" /><circle cx="6.800" cy="17" r="2.200" /><circle cx="15.800" cy="15" r="2.200" /></>}
            {kind === 'film' && <><rect x="3.500" y="5" width="17" height="14" rx="1.500" /><path d="M10 9.500v5l4.500-2.500z" /></>}
            {kind === 'file' && page}
        </svg>
    );
}

// A sealed item as a card: a letter in the corners like an identity card, a mark
// in the middle, and its name underneath.
function ItemFace({ name, type, bytes }: { name: string; type?: string; bytes: number }) {
    const kind = kindOf(name, type);
    const letter = (titleOf(name).match(/[A-Za-z0-9]/)?.[0] || '?').toUpperCase();
    return (
        <div className={`item-face ${kind}`}>
            <span className="pip top">{letter}</span>
            <span className="pip bottom">{letter}</span>
            <ItemIcon kind={kind} />
            <strong>{titleOf(name)}</strong>
            <span>{kind === 'login' ? 'Login' : `${KIND_NAME[kind]} · ${size(bytes)}`}</span>
        </div>
    );
}

// One sealed item lifted out of an open strongbox. The seated identity holds a
// key, so the item is opened here and shown; nothing is written to the device
// unless a copy is saved.
export function BoxItemSlip({ did, name }: { did: string; name: string }) {
    const g = useGame();
    const { km, data } = g;
    const box = data.boxes.find(b => b.did === did);
    const item = box?.items.find(i => i.name === name);
    const kind = kindOf(name, item?.type);
    const [opened, setOpened] = useState<{ url: string; text?: string; login?: Login } | null>(null);
    const [shown, setShown] = useState(false);
    const [problem, setProblem] = useState('');

    useEffect(() => {
        let live = true;
        let url = '';
        setOpened(null);
        setProblem('');
        km.getVaultItem(did, name).then(bytes => {
            if (!live) return;
            if (!bytes) return setProblem("This item couldn't be opened.");
            const fallback = kind === 'pdf' ? 'application/pdf' : 'application/octet-stream';
            url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: item?.type || fallback }));
            const text = kind === 'text' || kind === 'data' ? new TextDecoder().decode(bytes.subarray(0, 20000)) : undefined;
            let login: Login | undefined;
            if (kind === 'login') {
                try { login = JSON.parse(new TextDecoder().decode(bytes)); } catch { return setProblem("This login couldn't be read."); }
            }
            setOpened({ url, text, login });
        }, error => live && setProblem(String(error?.message || error)));
        return () => { live = false; if (url) URL.revokeObjectURL(url); };
    }, [km, did, name, kind, item?.type]);

    if (!box || !item) return null;

    function save() {
        if (!opened) return;
        const link = document.createElement('a');
        link.href = opened.url;
        link.download = name;
        link.click();
    }

    // A copied password is wiped from the clipboard after half a minute.
    async function copySecret(secret: string) {
        try {
            await navigator.clipboard.writeText(secret);
            g.note('Password copied. The clipboard is cleared in 30 seconds.');
            setTimeout(() => navigator.clipboard.writeText('').catch(() => undefined), 30000);
        } catch {
            g.note("The browser wouldn't allow copying. Use Show and copy it by hand.", true);
        }
    }

    async function takeOut() {
        if (!(await g.ask(`Remove ${titleOf(name)} from ${box!.name}? Key holders can no longer open it.`, 'Remove'))) return;
        const ok = await g.run('Removing…', () => km.removeVaultItem(did, name));
        if (ok) g.setLift(null);
    }

    return (
        <div className={`slip wide strongbox-slip ${box.mine ? '' : 'shared'}`}>
            <div className="row">
                <h2>{titleOf(name)}</h2>
                <span className="hint">{kind === 'login' ? 'Login' : `${KIND_NAME[kind]} · ${size(item.bytes)}`}</span>
            </div>
            <span className="hint">Sealed in {box.name}. Opened with your key, on this screen only.</span>
            {opened?.login && (
                <dl className="login-view">
                    <dt>Site</dt><dd>{opened.login.site}</dd>
                    <dt>User name</dt>
                    <dd>{opened.login.user || <span className="hint">None</span>}{opened.login.user && <button onClick={() => g.copy(opened.login!.user, 'User name')}>Copy</button>}</dd>
                    <dt>Password</dt>
                    <dd>
                        <code>{shown ? opened.login.password : '•'.repeat(12)}</code>
                        <button onClick={() => setShown(s => !s)}>{shown ? 'Hide' : 'Show'}</button>
                        <button className="gold" onClick={() => copySecret(opened.login!.password)}>Copy</button>
                    </dd>
                    {opened.login.notes && <><dt>Notes</dt><dd className="login-notes">{opened.login.notes}</dd></>}
                </dl>
            )}
            <div className="item-view" hidden={kind === 'login' && !problem}>
                {!opened && !problem && <p className="hint">Unsealing…</p>}
                {problem && <p className="problem">{problem}</p>}
                {opened && kind === 'picture' && <img src={opened.url} alt={name} />}
                {opened && kind === 'pdf' && <iframe src={opened.url} title={name} />}
                {opened && kind === 'sound' && <audio controls src={opened.url} />}
                {opened && kind === 'film' && <video controls src={opened.url} />}
                {opened && opened.text !== undefined && <pre>{opened.text}{item.bytes > 20000 ? '\n…' : ''}</pre>}
                {opened && kind === 'file' && <p className="hint">This kind of file can't be shown here. Save a copy to open it.</p>}
            </div>
            <div className="row wrap">
                {kind !== 'login' && <button disabled={!opened} onClick={save}>Save a copy</button>}
                {kind === 'login' && box.mine && <button disabled={!opened} onClick={() => g.setLift({ kind: 'login', did, name })}>Change</button>}
                {box.mine && <button className="danger" onClick={takeOut}>Remove</button>}
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Back in the strongbox</button></div>
        </div>
    );
}

// The safe: what keeps the wallet itself recoverable.
//
// The wallet is one recovery phrase plus what was built from it. The phrase
// brings back the keys; a network backup, sealed with those keys, brings back
// the identities, cards and address book. Either alone is not enough.
export function SafeSlip() {
    const g = useGame();
    const { km, data } = g;
    const [view, setView] = useState<'main' | 'phrase' | 'passphrase' | 'check' | 'bring' | 'restore'>('main');
    const [backedUp, setBackedUp] = useState<string | null | undefined>(undefined);
    const [secret, setSecret] = useState('');
    const [next, setNext] = useState('');
    const [again, setAgain] = useState('');
    const [words, setWords] = useState<string[] | null>(null);
    const [found, setFound] = useState<{ checked: number; invalid: number; deleted: number } | null>(null);
    const [did, setDid] = useState('');
    const [problem, setProblem] = useState('');

    // When the wallet was last backed up, read from the seed bank the phrase points to.
    async function lookUp() {
        try {
            const bank = await km.resolveSeedBank();
            const backup = (bank.didDocumentData as any)?.wallet;
            if (!backup) return setBackedUp(null);
            const doc = await km.resolveDID(backup);
            setBackedUp(doc.didDocumentMetadata?.created || null);
        } catch {
            setBackedUp(null);
        }
    }
    useEffect(() => { lookUp(); }, []);

    function go(to: typeof view) {
        setView(to);
        setSecret(''); setNext(''); setAgain(''); setWords(null); setFound(null); setDid(''); setProblem('');
    }

    // Anything that shows or changes a secret asks for the passphrase again.
    async function proven(): Promise<boolean> {
        try {
            await openWallet(secret, false);
            return true;
        } catch {
            setProblem("That passphrase doesn't open this wallet.");
            return false;
        }
    }

    async function backUp() {
        const done = await g.run('Backing up the wallet…', () => km.backupWallet(), false);
        if (done) {
            g.note('Wallet backed up');
            lookUp();
        }
    }

    async function saveFile() {
        const file = await g.run('Writing the wallet file…', () => km.exportEncryptedWallet(), false);
        if (!file) return;
        const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'keymaster-wallet.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    async function showPhrase() {
        if (!(await proven())) return;
        const phrase = await g.run('Opening the safe…', () => km.decryptMnemonic(), false);
        if (phrase) setWords(phrase.split(' '));
    }

    async function changePassphrase() {
        if (!next) return setProblem('Enter a new passphrase.');
        if (next !== again) return setProblem("The new passphrases don't match.");
        if (!(await proven())) return;
        const ok = await g.run('Changing the passphrase…', () => km.changePassphrase(next), false);
        if (ok) {
            g.note('Passphrase changed');
            go('main');
        }
    }

    // Replace this browser's wallet with the last backup on the network. The
    // keys are the same either way (they come from the recovery phrase); what
    // changes is the list of identities, cards and addresses, which goes back to
    // what it was when that backup was made.
    async function restore() {
        if (!(await proven())) return;
        const ok = await g.run('Bringing the backup back…', async () => {
            // Keymaster's recoverWallet hands back the wallet it already had when it
            // can't read the backup, with no error. Read the backup here first, so
            // a missing one or a node that doesn't answer is said out loud.
            const bank = await km.resolveSeedBank();
            const backup = (bank.didDocumentData as any)?.wallet;
            if (!backup) throw new Error('There is no backup of this wallet on the network.');
            const kept = await km.resolveAsset(backup) as any;
            if (typeof kept?.backup !== 'string') throw new Error("The backup couldn't be read at this node. Nothing was changed.");
            await km.recoverWallet(backup);
            return true;
        });
        if (ok) {
            g.note('The wallet is as it was in the backup');
            g.setLift(null);
        }
    }

    async function check() {
        const result = await g.run('Checking the wallet…', () => km.checkWallet(), false);
        if (result) setFound(result);
    }

    async function clean() {
        if (!(await g.ask("Clean the wallet? Everything this node can't find or that was revoked is removed from the wallet. If any of it lives at another node, move the table there instead.", 'Clean'))) return;
        const fixed = await g.run('Cleaning…', () => km.fixWallet());
        if (fixed) {
            const total = fixed.idsRemoved + fixed.ownedRemoved + fixed.heldRemoved + fixed.aliasesRemoved;
            g.note(`Removed ${total} ${total === 1 ? 'entry' : 'entries'}`);
            setFound(null);
        }
    }

    async function backUpId() {
        const ok = await g.run(`Backing up ${data.me!.name}…`, () => km.backupId(), false);
        if (ok) g.note(`${data.me!.name} backed up`);
    }

    async function bringBack() {
        if (!did.trim().startsWith('did:')) return setProblem("Paste the identity's DID.");
        const name = await g.run('Bringing the identity back…', () => km.recoverId(did.trim()));
        if (name) {
            g.note(`${name} is back at the table`);
            g.setLift(null);
        }
    }

    const away = data.ids.filter(id => id.away).length;

    if (view === 'phrase') {
        return (
            <div className="slip safe-slip">
                <h2>Recovery phrase</h2>
                {!words && (
                    <form onSubmit={e => { e.preventDefault(); showPhrase(); }}>
                        <p>These twelve words are the wallet. Anyone who sees them can take every identity in it. Make sure no one is looking and nothing is recording your screen.</p>
                        <label>Passphrase
                            <input type="password" value={secret} onChange={e => { setSecret(e.target.value); setProblem(''); }} autoFocus autoComplete="current-password" />
                        </label>
                        {problem && <p className="problem" role="alert">{problem}</p>}
                        <div className="row end">
                            <button type="button" onClick={() => go('main')}>Back</button>
                            <button className="gold" type="submit">Show the words</button>
                        </div>
                    </form>
                )}
                {words && (
                    <>
                        <ol className="phrase">{words.map((word, i) => <li key={i}>{word}</li>)}</ol>
                        <p className="problem">Write them down in order and keep the paper somewhere safe. Don't photograph them or paste them anywhere.</p>
                        <div className="row end"><button className="gold" onClick={() => go('main')}>Hide them</button></div>
                    </>
                )}
            </div>
        );
    }

    if (view === 'passphrase') {
        return (
            <form className="slip safe-slip" onSubmit={e => { e.preventDefault(); changePassphrase(); }}>
                <h2>Change passphrase</h2>
                <p>The passphrase locks the wallet in this browser. Changing it doesn't change the recovery phrase or any identity.</p>
                <label>Current passphrase
                    <input type="password" value={secret} onChange={e => { setSecret(e.target.value); setProblem(''); }} autoFocus autoComplete="current-password" />
                </label>
                <label>New passphrase
                    <input type="password" value={next} onChange={e => { setNext(e.target.value); setProblem(''); }} autoComplete="new-password" />
                </label>
                <label>New passphrase again
                    <input type="password" value={again} onChange={e => { setAgain(e.target.value); setProblem(''); }} autoComplete="new-password" />
                </label>
                {problem && <p className="problem" role="alert">{problem}</p>}
                <div className="row end">
                    <button type="button" onClick={() => go('main')}>Back</button>
                    <button className="gold" type="submit">Change it</button>
                </div>
            </form>
        );
    }

    if (view === 'restore') {
        const when = backedUp ? new Date(backedUp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
        return (
            <form className="slip safe-slip" onSubmit={e => { e.preventDefault(); restore(); }}>
                <h2>Restore from the backup</h2>
                <p>This replaces the wallet in this browser with the backup made {when}. Use it to catch this device up after backing up on another one.</p>
                <p className="problem">Anything added in this browser since that backup leaves the wallet: identities, cards and addresses. If this browser has something newer worth keeping, go back and back it up first.</p>
                <label>Passphrase
                    <input type="password" value={secret} onChange={e => { setSecret(e.target.value); setProblem(''); }} autoFocus autoComplete="current-password" />
                </label>
                {problem && <p className="problem" role="alert">{problem}</p>}
                <div className="row end">
                    <button type="button" onClick={() => go('main')}>Back</button>
                    <button className="danger" type="submit">Replace this wallet</button>
                </div>
            </form>
        );
    }

    if (view === 'check') {
        const bad = found ? found.invalid + found.deleted : 0;
        return (
            <div className="slip safe-slip">
                <h2>Check the wallet</h2>
                {!found && <p>Looks up everything the wallet holds at this node: identities, cards, album, address book.</p>}
                {found && bad === 0 && <p>All {found.checked} entries are in order.</p>}
                {found && bad > 0 && (
                    <>
                        <p>{found.checked} checked. {found.invalid} can't be found at this node and {found.deleted} {found.deleted === 1 ? 'was' : 'were'} revoked.</p>
                        {(away > 0 || data.assets.some(a => a.away)) && <p className="problem">Some of your identities or cards live at another node. They count as not found here; cleaning would remove them from the wallet.</p>}
                    </>
                )}
                <div className="row end">
                    <button onClick={() => go('main')}>Back</button>
                    {found && bad > 0 && <button className="danger" onClick={clean}>Clean the wallet</button>}
                    <button className="gold" onClick={check}>{found ? 'Check again' : 'Check'}</button>
                </div>
            </div>
        );
    }

    if (view === 'bring') {
        return (
            <form className="slip safe-slip" onSubmit={e => { e.preventDefault(); bringBack(); }}>
                <h2>Bring an identity back</h2>
                <p>An identity that was backed up from a wallet with this same recovery phrase can be brought back by its DID.</p>
                <label>Identity DID
                    <input value={did} onChange={e => { setDid(e.target.value); setProblem(''); }} placeholder="did:cid:bagaaiera…" autoFocus />
                </label>
                {problem && <p className="problem" role="alert">{problem}</p>}
                <div className="row end">
                    <button type="button" onClick={() => go('main')}>Back</button>
                    <button className="gold" type="submit">Bring it back</button>
                </div>
            </form>
        );
    }

    return (
        <div className="slip wide safe-slip">
            <h2>The safe</h2>
            <p>Your wallet is one recovery phrase and what was built from it. The phrase brings back the keys. A backup brings back the identities, cards and address book. You need both.</p>
            <div className="safe-grid">
                <button onClick={() => go('phrase')}>
                    <strong>Recovery phrase</strong>
                    <span>Show the twelve words</span>
                </button>
                <button onClick={backUp}>
                    <strong>Back up the wallet</strong>
                    <span>{backedUp === undefined ? 'Looking…' : backedUp ? `Last backed up ${new Date(backedUp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Never backed up'}</span>
                </button>
                <button disabled={!backedUp} onClick={() => go('restore')}>
                    <strong>Restore from the backup</strong>
                    <span>{backedUp ? 'Replace this wallet with it' : backedUp === undefined ? 'Looking…' : 'There is no backup yet'}</span>
                </button>
                <button onClick={saveFile}>
                    <strong>Save a wallet file</strong>
                    <span>A locked copy to keep offline</span>
                </button>
                <button onClick={() => go('passphrase')}>
                    <strong>Change passphrase</strong>
                    <span>The lock on this browser's copy</span>
                </button>
                <button onClick={backUpId}>
                    <strong>Back up {data.me!.name}</strong>
                    <span>This identity alone</span>
                </button>
                <button onClick={() => go('bring')}>
                    <strong>Bring an identity back</strong>
                    <span>By its DID</span>
                </button>
                <button onClick={() => go('check')}>
                    <strong>Check the wallet</strong>
                    <span>Find what's missing or revoked</span>
                </button>
            </div>
            <span className="hint">The backup is sealed with your recovery phrase and stored on the network, so anything you add after it isn't covered until you back up again. Kept wires and album pages live only in this browser and aren't in any backup.</span>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// Write a login, or change one. Saved as a sealed item in the strongbox.
export function LoginSlip({ did, name }: { did: string; name?: string }) {
    const g = useGame();
    const { km, data } = g;
    const box = data.boxes.find(b => b.did === did);
    const [login, setLogin] = useState<Login>({ site: '', user: '', password: '', notes: '' });
    const [ready, setReady] = useState(!name);
    const [shown, setShown] = useState(!name);
    const [problem, setProblem] = useState('');

    useEffect(() => {
        if (!name) return;
        let live = true;
        km.getVaultItem(did, name).then(bytes => {
            if (!live || !bytes) return;
            try { setLogin({ site: titleOf(name), user: '', password: '', notes: '', ...JSON.parse(new TextDecoder().decode(bytes)) }); } catch { setProblem("This login couldn't be read."); }
            setReady(true);
        }, error => live && setProblem(String(error?.message || error)));
        return () => { live = false; };
    }, [km, did, name]);

    if (!box) return null;
    const set = (field: keyof Login, value: string) => { setLogin(l => ({ ...l, [field]: value })); setProblem(''); };
    const back = () => g.setLift(name ? { kind: 'boxItem', did, name } : null);

    async function seal() {
        const site = login.site.trim();
        if (!site) return setProblem('Name the site or service this login is for.');
        if (!login.password) return setProblem('Enter a password, or make one.');
        const item = site + LOGIN_EXT;
        if (item !== name && box!.items.some(i => i.name === item)) return setProblem(`This strongbox already has a login for ${site}.`);
        const ok = await g.run('Sealing the login…', async () => {
            const sealed: Login = { site, user: login.user.trim(), password: login.password, notes: login.notes.trim() };
            await km.addVaultItem(did, item, Buffer.from(JSON.stringify(sealed), 'utf-8'));
            if (name && name !== item) await km.removeVaultItem(did, name);
            return true;
        });
        if (ok) {
            g.note(`${site} sealed in ${box!.name}`);
            g.setLift(null);
        }
    }

    return (
        <form className="slip strongbox-slip" onSubmit={e => { e.preventDefault(); seal(); }} autoComplete="off">
            <h2>{name ? `Change ${titleOf(name)}` : 'Write a login'}</h2>
            <span className="hint">Sealed in {box.name}. Key holders can read it; nobody else can.</span>
            {!ready && !problem && <p className="hint">Unsealing…</p>}
            {ready && (
                <>
                    <label>Site or service
                        <input value={login.site} onChange={e => set('site', e.target.value)} placeholder="example.com" autoFocus={!name} autoComplete="off" />
                    </label>
                    <label>User name
                        <input value={login.user} onChange={e => set('user', e.target.value)} autoComplete="off" spellCheck={false} />
                    </label>
                    <label>Password
                        <div className="row">
                            <input type={shown ? 'text' : 'password'} value={login.password} onChange={e => set('password', e.target.value)} autoComplete="new-password" spellCheck={false} />
                            <button type="button" onClick={() => setShown(s => !s)}>{shown ? 'Hide' : 'Show'}</button>
                            <button type="button" onClick={() => { set('password', newPassword()); setShown(true); }}>Make one</button>
                        </div>
                    </label>
                    <label>Notes
                        <textarea rows={2} value={login.notes} onChange={e => set('notes', e.target.value)} />
                    </label>
                </>
            )}
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={back}>Cancel</button>
                <button className="gold" type="submit" disabled={!ready}>Seal it</button>
            </div>
        </form>
    );
}
