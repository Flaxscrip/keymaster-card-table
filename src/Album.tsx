// The album: the seated identity's assets, sleeved as cards.
//
// A card is a Keymaster asset: a picture (createImage), a document
// (createFile) or a note (createAsset with JSON). Pages are private: they
// are kept in this browser only and never written to the node, so nobody
// can see how you sorted your cards.
import { DragEvent, useEffect, useRef, useState } from 'react';
import { Buffer } from 'buffer';
import { AssetCard, readAsset, useGame } from './game';
import { fetchData, nodeName } from './wallet';
import { shortDid } from './crest';
import { when } from './cards';

interface Page {
    id: string;
    name: string;
    cards: string[];
}

const PAGES_KEY = 'cardTable.albumPages';
const PRIVATE_KEY = 'cardTable.keepOnNode';

// New cards go on the node's default registry, or on 'local' when the player
// keeps them to this node. A local card is never announced to other nodes.
function newCardOptions(registries: string[]): { registry?: string } {
    return localStorage.getItem(PRIVATE_KEY) === 'yes' && registries.includes('local') ? { registry: 'local' } : {};
}
const DRAG_TYPE = 'card/asset';

const SORTED = [
    { id: 'loose', name: 'Loose cards' },
    { id: 'picture', name: 'Pictures' },
    { id: 'document', name: 'Documents' },
    { id: 'note', name: 'Notes and data' },
];

const KIND_LABEL: Record<AssetCard['kind'], string> = {
    picture: 'Picture',
    document: 'Document',
    note: 'Note',
    data: 'Data',
};

function readAll(): Record<string, Page[]> {
    try {
        return JSON.parse(localStorage.getItem(PAGES_KEY) || '{}');
    } catch {
        return {};
    }
}

function usePages(owner: string): [Page[], (pages: Page[]) => void] {
    const [pages, setPages] = useState<Page[]>(() => readAll()[owner] || []);
    useEffect(() => setPages(readAll()[owner] || []), [owner]);
    function save(next: Page[]) {
        localStorage.setItem(PAGES_KEY, JSON.stringify({ ...readAll(), [owner]: next }));
        setPages(next);
    }
    return [pages, save];
}

// Put a card on one page, taking it off any other. 'loose' takes it off all.
function place(pages: Page[], did: string, pageId: string): Page[] {
    return pages.map(page => ({
        ...page,
        cards: page.cards.filter(d => d !== did).concat(page.id === pageId ? [did] : []),
    }));
}

function size(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const pictures = new Map<string, Promise<string | null>>();

function usePicture(card?: AssetCard): string | null {
    const [url, setUrl] = useState<string | null>(null);
    const file = card?.kind === 'picture' ? card.file : undefined;
    useEffect(() => {
        let live = true;
        setUrl(null);
        if (file) {
            if (!pictures.has(file.cid)) {
                pictures.set(file.cid, fetchData(file.cid)
                    .then(bytes => bytes ? `data:${file.type};base64,${bytes.toString('base64')}` : null)
                    .catch(() => null));
            }
            pictures.get(file.cid)!.then(found => { if (live) setUrl(found); });
        }
        return () => { live = false; };
    }, [file?.cid]);
    return url;
}

function AssetFace({ card, big }: { card: AssetCard; big?: boolean }) {
    const picture = usePicture(card);
    if (card.away) {
        return (
            <div className={`asset away ${big ? 'big' : ''}`}>
                <span className="asset-kind">{KIND_LABEL[card.kind]}</span>
                <div className="asset-art"><p>At {nodeName(card.away)}</p></div>
                <span className="asset-name">{card.name}</span>
            </div>
        );
    }
    return (
        <div className={`asset ${card.kind} ${big ? 'big' : ''}`}>
            <span className="asset-kind">{KIND_LABEL[card.kind]}{card.registry === 'local' && <em>This node only</em>}</span>
            <div className="asset-art">
                {card.kind === 'picture' && (picture ? <img src={picture} alt="" /> : <span className="hint">Developing…</span>)}
                {card.kind === 'document' && <span className="doc-mark">{(card.file?.filename.split('.').pop() || 'file').slice(0, 4)}</span>}
                {card.kind === 'note' && <p>{card.data.note.text}</p>}
                {card.kind === 'data' && <p className="mono">{JSON.stringify(card.data, null, 1)}</p>}
            </div>
            <span className="asset-name">{card.name}</span>
        </div>
    );
}

// Turn picked files into picture and document cards owned by the seated identity.
export async function sleeveFiles(g: ReturnType<typeof useGame>, files: FileList | File[] | null): Promise<string[] | undefined> {
    if (!files?.length) return undefined;
    const list = Array.from(files);
    return g.run(list.length === 1 ? `Sleeving ${list[0].name}…` : `Sleeving ${list.length} cards…`, async () => {
        const dids: string[] = [];
        for (const file of list) {
            const buffer = Buffer.from(await file.arrayBuffer());
            const options = { filename: file.name, ...newCardOptions(g.data.registries) };
            let did = '';
            if (file.type.startsWith('image/')) {
                // Keymaster reads the picture's size; a format it can't read is kept as a document.
                did = await g.km.createImage(buffer, options).catch(() => '');
            }
            dids.push(did || await g.km.createFile(buffer, options));
        }
        return dids;
    });
}

export default function Album({ page }: { page?: string }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const [pages, savePages] = usePages(me.did);
    const [current, setCurrent] = useState(page || 'loose');
    const [naming, setNaming] = useState(false);
    const [pageName, setPageName] = useState('');
    const [keep, setKeep] = useState(localStorage.getItem(PRIVATE_KEY) === 'yes');
    const hasLocal = data.registries.includes('local');
    const picker = useRef<HTMLInputElement>(null);

    const custom = pages.find(p => p.id === current);
    const sleeved = new Set(pages.flatMap(p => p.cards));
    const shown = custom
        ? data.assets.filter(a => custom.cards.includes(a.did))
        : data.assets.filter(a =>
            current === 'loose' ? !sleeved.has(a.did)
                : current === 'note' ? a.kind === 'note' || a.kind === 'data'
                    : a.kind === current);
    const title = custom?.name || SORTED.find(p => p.id === current)?.name || '';

    function count(id: string): number {
        if (id === 'loose') return data.assets.filter(a => !sleeved.has(a.did)).length;
        if (id === 'note') return data.assets.filter(a => a.kind === 'note' || a.kind === 'data').length;
        return data.assets.filter(a => a.kind === id).length;
    }

    async function addFiles(files: FileList | null) {
        const made = await sleeveFiles(g, files);
        if (made && custom) {
            savePages(made.reduce((all, did) => place(all, did, custom.id), pages));
        }
        if (picker.current) picker.current.value = '';
    }

    function dropOnPage(event: DragEvent, pageId: string) {
        const did = event.dataTransfer.getData(DRAG_TYPE);
        if (!did) return;
        event.preventDefault();
        savePages(place(pages, did, pageId));
    }

    function dropFiles(event: DragEvent) {
        if (event.dataTransfer.files.length) {
            event.preventDefault();
            addFiles(event.dataTransfer.files);
        }
    }

    function addPage() {
        const name = pageName.trim();
        if (!name) return;
        const id = `page-${Date.now()}`;
        savePages([...pages, { id, name, cards: [] }]);
        setCurrent(id);
        setNaming(false);
        setPageName('');
    }

    async function removePage() {
        if (custom && await g.ask(`Remove the ${custom.name} page? Its cards go back to loose cards.`, 'Remove page')) {
            savePages(pages.filter(p => p.id !== custom.id));
            setCurrent('loose');
        }
    }

    const allowDrop = (event: DragEvent) => event.preventDefault();

    return (
        <section className="album" aria-label="Album" style={{ gridRow: 'show-start / hand-end', gridColumn: 'show-start / show-end' }}>
            <nav className="album-tabs" aria-label="Album pages">
                {SORTED.map(tab => (
                    <button
                        key={tab.id}
                        className={`album-tab sorted ${current === tab.id ? 'on' : ''}`}
                        onClick={() => setCurrent(tab.id)}
                        onDragOver={tab.id === 'loose' ? allowDrop : undefined}
                        onDrop={tab.id === 'loose' ? e => dropOnPage(e, 'loose') : undefined}
                    >
                        <span>{tab.name}</span><span>{count(tab.id)}</span>
                    </button>
                ))}
                <hr />
                {pages.map(tab => (
                    <button
                        key={tab.id}
                        className={`album-tab ${current === tab.id ? 'on' : ''}`}
                        onClick={() => setCurrent(tab.id)}
                        onDragOver={allowDrop}
                        onDrop={e => dropOnPage(e, tab.id)}
                    >
                        <span>{tab.name}</span><span>{tab.cards.filter(d => data.assets.some(a => a.did === d)).length}</span>
                    </button>
                ))}
                {naming ? (
                    <form onSubmit={e => { e.preventDefault(); addPage(); }}>
                        <input aria-label="Page name" value={pageName} onChange={e => setPageName(e.target.value)} placeholder="Family" autoFocus />
                    </form>
                ) : <button className="album-tab new" onClick={() => setNaming(true)}>New page</button>}
            </nav>

            <section className="album-page" onDragOver={allowDrop} onDrop={dropFiles}>
                <header>
                    <h2>{title}</h2>
                    <span className="hint">{custom ? 'A private page, kept in this browser only' : 'Sorted for you'}</span>
                    {custom && <button className="quiet" onClick={removePage}>Remove page</button>}
                </header>
                <div className="pockets">
                    {shown.map(card => (
                        <button
                            key={card.did}
                            className="pocket"
                            draggable
                            onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, card.did); e.dataTransfer.effectAllowed = 'move'; }}
                            onClick={() => g.setLift({ kind: 'asset', did: card.did, page: current })}
                            aria-label={`${KIND_LABEL[card.kind]}, ${card.name}`}
                        >
                            <AssetFace card={card} />
                        </button>
                    ))}
                    <button className="pocket empty" onClick={() => picker.current?.click()}>Add pictures or files</button>
                    <button className="pocket empty" onClick={() => g.setLift({ kind: 'note', page: current })}>Write a note</button>
                </div>
                <input ref={picker} type="file" multiple hidden onChange={e => addFiles(e.target.files)} />
                <footer>
                    {hasLocal && (
                        <label className="tick">
                            <input type="checkbox" checked={keep} onChange={e => { setKeep(e.target.checked); localStorage.setItem(PRIVATE_KEY, e.target.checked ? 'yes' : 'no'); }} />
                            Keep new cards on this node only
                        </label>
                    )}
                    <span className="hint">
                        {hasLocal && keep
                            ? `New cards stay at ${nodeName(g.node)} and aren't announced to other nodes. They aren't sealed: anyone who reaches this node with a card's DID can read it.`
                            : "Cards aren't sealed: anyone who has a card's DID can read it."}
                    </span>
                    <button onClick={g.closeAlbum}>Close album</button>
                </footer>
            </section>
        </section>
    );
}

// One card lifted out of its pocket.
export function AssetSlip({ did, page }: { did: string; page?: string }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const card = data.assets.find(a => a.did === did);
    const [pages, savePages] = usePages(me.did);
    const [to, setTo] = useState('');
    const picker = useRef<HTMLInputElement>(null);
    const back = () => g.setLift({ kind: 'album', page });
    if (!card) return null;

    if (card.away) {
        return (
            <div className="slip">
                <h2>{card.name}</h2>
                <p>This card was kept at {nodeName(card.away)} only, so it can't be seen from {nodeName(g.node)}. Move the table back to pick it up.</p>
                <div className="row end">
                    <button onClick={back}>Back in the album</button>
                    <button className="gold" onClick={async () => { if (await g.moveTo(card.away!)) back(); }}>Move to {nodeName(card.away)}</button>
                </div>
            </div>
        );
    }

    const onPage = pages.find(p => p.cards.includes(did))?.id || 'loose';
    const players = [
        ...data.ids.filter(id => !id.current).map(id => ({ name: id.name, did: id.did })),
        ...data.contacts.map(c => ({ name: c.name, did: c.did })),
    ];

    async function replace(files: FileList | null) {
        const file = files?.[0];
        if (!file) return;
        const ok = await g.run('Replacing the card…', async () => {
            const buffer = Buffer.from(await file.arrayBuffer());
            return card!.kind === 'picture'
                ? km.updateImage(did, buffer, { filename: file.name })
                : km.updateFile(did, buffer, { filename: file.name });
        });
        if (ok) g.note('Card replaced. Its DID stays the same.');
    }

    async function save() {
        const file = card!.file!;
        const bytes = await g.run('Fetching the file…', () => fetchData(file.cid), false);
        if (!bytes) return;
        const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file.type }));
        const link = document.createElement('a');
        link.href = url;
        link.download = file.filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    async function duplicate() {
        const copy = await g.run('Copying the card…', () => km.cloneAsset(did, card!.registry === 'local' ? { registry: 'local' } : newCardOptions(data.registries)));
        if (copy) {
            if (onPage !== 'loose') savePages(place(pages, copy, onPage));
            g.note('Copied. The copy remembers its original.');
        }
    }

    async function hand() {
        const player = players.find(p => p.did === to);
        if (!player) return;
        if (await g.ask(`Hand ${card!.name} to ${player.name}? It becomes theirs and leaves your album.`, 'Hand it over')) {
            const ok = await g.run(`Handing it to ${player.name}…`, () => km.transferAsset(did, player.did));
            if (ok) {
                savePages(place(pages, did, 'loose'));
                back();
            }
        }
    }

    async function burn() {
        if (await g.ask(`Burn ${card!.name}? Its DID stops working for everyone, and this can't be undone.`, 'Burn it')) {
            const ok = await g.run('Burning the card…', () => km.revokeDID(did));
            if (ok) {
                savePages(place(pages, did, 'loose'));
                back();
            }
        }
    }

    return (
        <div className="slip wide asset-slip">
            <AssetFace card={card} big />
            <dl className="facts">
                <dt>DID</dt><dd className="mono" title={card.did}>{shortDid(card.did)}</dd>
                <dt>Registry</dt><dd>{card.registry}</dd>
                <dt>Made</dt><dd>{when(card.created)}</dd>
                {card.file && <><dt>Size</dt><dd>{size(card.file.bytes)}</dd></>}
                {card.cloned && <><dt>Copy of</dt><dd className="mono" title={card.cloned}>{shortDid(card.cloned)}</dd></>}
            </dl>
            <div className="row wrap">
                <button onClick={() => g.copy(card.did, 'DID')}>Copy DID</button>
                {card.file && <button onClick={save}>Save a copy</button>}
                {card.file && <button onClick={() => picker.current?.click()}>Replace</button>}
                {card.kind === 'note' && <button onClick={() => g.setLift({ kind: 'note', did, page })}>Rewrite</button>}
                {card.kind === 'data' && <button onClick={() => g.setLift({ kind: 'raw', title: card.name, json: card.data })}>Raw data</button>}
                <button onClick={duplicate}>Duplicate</button>
                <button className="danger" onClick={burn}>Burn</button>
            </div>
            <input ref={picker} type="file" hidden accept={card.kind === 'picture' ? 'image/*' : undefined} onChange={e => replace(e.target.files)} />
            <label className="inline">Page
                <select value={onPage} onChange={e => savePages(place(pages, did, e.target.value))}>
                    <option value="loose">Loose cards</option>
                    {pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
            </label>
            {players.length > 0 && (
                <div className="row">
                    <label className="inline grow">Hand to
                        <select value={to} onChange={e => setTo(e.target.value)}>
                            <option value="">Choose a player</option>
                            {players.map(p => <option key={p.did} value={p.did}>{p.name}</option>)}
                        </select>
                    </label>
                    {to && <button className="gold" onClick={hand}>Hand it over</button>}
                </div>
            )}
            <div className="row end"><button onClick={back}>Back in the album</button></div>
        </div>
    );
}

// Write a new note card, or rewrite one you hold.
export function NoteSlip({ did, page }: { did?: string; page?: string }) {
    const g = useGame();
    const { km, data } = g;
    const existing = data.assets.find(a => a.did === did);
    const [pages, savePages] = usePages(data.me!.did);
    const [title, setTitle] = useState(existing?.data.note?.title || '');
    const [text, setText] = useState(existing?.data.note?.text || '');
    const [problem, setProblem] = useState('');
    const back = () => g.setLift(did ? { kind: 'asset', did, page } : { kind: 'album', page });

    async function write() {
        if (!title.trim() || !text.trim()) {
            setProblem('Give the note a title and something to say.');
            return;
        }
        const note = { title: title.trim(), text };
        const result = await g.run('Writing the note…', () => did
            ? km.mergeData(did, { note }).then(() => did)
            : km.createAsset({ note }, newCardOptions(data.registries)));
        if (result) {
            if (!did && pages.some(p => p.id === page)) savePages(place(pages, result, page!));
            g.setLift({ kind: 'album', page });
        }
    }

    return (
        <form className="slip wide" onSubmit={e => { e.preventDefault(); write(); }}>
            <h2>{did ? 'Rewrite the note' : 'Write a note'}</h2>
            <p>A note isn't sealed. Anyone who has its DID can read it, so keep secrets for the vault.</p>
            <label>Title
                <input value={title} onChange={e => { setTitle(e.target.value); setProblem(''); }} placeholder="House facts" autoFocus />
            </label>
            <label>Note
                <textarea rows={6} value={text} onChange={e => { setText(e.target.value); setProblem(''); }} placeholder="Bins go out on Tuesday" />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={back}>Cancel</button>
                <button className="gold" type="submit">{did ? 'Save note' : 'Write note'}</button>
            </div>
        </form>
    );
}

// A card someone handed you, read in the showdown. If it was made over to the
// seated identity, sleeving it tells this wallet it is yours: a transfer
// changes the owner on the network but sends no notice, so the wallet has to
// be told. Someone else's card can be looked at and copied.
export function HandedSlip({ did }: { did: string }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const [card, setCard] = useState<AssetCard | null>(null);
    const [owner, setOwner] = useState('');
    const [problem, setProblem] = useState('');

    useEffect(() => {
        let live = true;
        km.resolveDID(did).then(doc => {
            if (!live) return;
            const read = readAsset(did, doc, g.nameOf(did));
            if (read) {
                setCard(read);
                setOwner(doc.didDocument?.controller || '');
            } else {
                setProblem("That isn't a card the album can hold.");
            }
        }, () => live && setProblem("This node can't find that card."));
        return () => { live = false; };
    }, [did]);

    async function sleeve() {
        const ok = await g.run('Sleeving the card…', () => km.addToOwned(did));
        if (ok) {
            g.note(`${card!.name} is in your album`);
            g.setLift({ kind: 'asset', did });
        }
    }

    async function duplicate() {
        const copy = await g.run('Copying the card…', () => km.cloneAsset(did, newCardOptions(data.registries)));
        if (copy) {
            g.note('A copy is in your album. It remembers its original.');
            g.setLift({ kind: 'asset', did: copy });
        }
    }

    if (!card) {
        return (
            <div className="slip">
                <p>{problem || 'Looking at the card…'}</p>
                <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
            </div>
        );
    }

    const mine = owner === me.did;
    const ownerName = mine ? me.name : g.nameOf(owner) || shortDid(owner);
    return (
        <div className="slip wide asset-slip">
            <AssetFace card={card} big />
            <p>
                {mine
                    ? `This card was handed to ${me.name}. Sleeve it to keep it in your album.`
                    : `This card belongs to ${ownerName}. You can look, or make a copy of your own.`}
            </p>
            <div className="row end wrap">
                <button onClick={() => g.setLift(null)}>Put down</button>
                <button onClick={() => g.copy(did, 'DID')}>Copy DID</button>
                {mine
                    ? <button className="gold" onClick={sleeve}>Sleeve it in my album</button>
                    : <button className="gold" onClick={duplicate}>Duplicate into my album</button>}
            </div>
        </div>
    );
}
