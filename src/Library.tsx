// The Library: a private shelf of photos, films, music and files.
//
// Nothing here is on the public network. The items and files live on a private
// Archon node, and this table reaches it through a door (library/server) that
// lets in only people seated in one Card Room. The wallet signs in to the door
// by signing a one-time number, and files each item itself, signed with its
// own key, so every item carries a history of who added and changed it.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useGame } from './game';
import { Crest, shortDid } from './crest';
import { useAuthor } from './MemeplexTable';
import { Tile, drop } from './CardRoom';
import { hold, touch } from './hold';
import { doorKeymaster } from './wallet';
import { sleeveFiles } from './Album';
import type { Keymaster } from './wallet';
import { mark, register, useBack } from './back';
import { CatalogueZones, forgetCatalogue, NowPlaying, readCatalogue, useCatalogueSources, useQueue } from './Catalogue';

type Kind = 'photo' | 'film' | 'track' | 'file';
const SHELVES: { kind: Kind; name: string; one: string; mark: string }[] = [
    { kind: 'photo', name: 'Albums', one: 'photo', mark: '▣' },
    { kind: 'film', name: 'Reels', one: 'film', mark: '▶' },
    { kind: 'track', name: 'Records', one: 'track', mark: '♪' },
    { kind: 'file', name: 'Files', one: 'file', mark: '▤' },
];
const kindOf = (type: string): Kind => type.startsWith('image/') ? 'photo' : type.startsWith('video/') ? 'film' : type.startsWith('audio/') ? 'track' : 'file';
const LEVELS = ['member', 'moderator', 'admin', 'owner'];
const atLeast = (level: string | undefined, wanted: string) => LEVELS.indexOf(level || '') >= LEVELS.indexOf(wanted);

export interface LibItem {
    did: string;
    by: string;
    created: string;
    version: number;
    kind: Kind;
    title: string;
    file?: { cid: string; bytes: number; type: string; name?: string };
    collections?: string[];
    folder: string; // where it sits in the library's tree; '' is the root
    name: string;   // its file name there
}

// What the door's local model wrote about a file: the library's index.
interface Entry { title: string; author: string; year: number | null; category: string; topics: string[]; summary: string; read?: boolean }
interface Asked { question: string; answer: string; used: string[]; hits: string[] }
interface Session { token: string; level: string; did: string }
interface Store {
    door: string;
    info: { name: string; room: string } | null;
    unreachable: boolean;
    session: Session | null;
    items: LibItem[];
    links: Record<string, string>;
    named: string[];
    folders: string[];
    treeCid: string;
    folder: string;
    filter: Kind | null;
    catalog: Record<string, Entry>;
    cataloguing: { on: boolean; model: string | null; pending: number };
    byIndex: boolean;
    category: string | null;
    asked: Asked | null;
    collection: string | null;
    playing: string | null;
    incoming: { id: number; name: string }[];
}

// ---- One store for the table and the lifted cards ----
const DOOR_KEY = 'cardTable.library.door';
const SESSION_KEY = 'cardTable.library.session';
// The door is on the Table's own host: port 4260, or 8443 when the Table is
// served over https (service/mac/https.sh puts the door there).
const defaultDoor = () => location.protocol === 'https:' ? `https://${location.hostname}:8443` : `http://${location.hostname}:4260`;
let store: Store = {
    door: localStorage.getItem(DOOR_KEY) || defaultDoor(), info: null, unreachable: false, session: null,
    items: [], links: {}, named: [], folders: [], treeCid: '', folder: '', filter: null, catalog: {}, cataloguing: { on: false, model: null, pending: 0 }, byIndex: false, category: null, asked: null, collection: null, playing: null, incoming: [],
};
const watchers = new Set<() => void>();
const set = (change: Partial<Store>) => { store = { ...store, ...change }; watchers.forEach(watch => watch()); };
export const useLibrary = () => useSyncExternalStore(watch => { watchers.add(watch); return () => { watchers.delete(watch); }; }, () => store);

async function call(path: string, init: RequestInit = {}) {
    const answer = await fetch(store.door + path, {
        ...init,
        headers: {
            ...(typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
            ...(store.session ? { authorization: `Bearer ${store.session.token}` } : {}),
            ...init.headers,
        },
    });
    if (answer.status === 401 && store.session) {
        sessionStorage.removeItem(SESSION_KEY);
        set({ session: null, items: [], links: {}, named: [] });
    }
    if (!answer.ok) throw new Error((await answer.json().catch(() => null))?.error || `The library answered ${answer.status}`);
    return answer.json();
}

async function knock(me?: string) {
    try {
        const info = await (await fetch(`${store.door}/library/status`)).json();
        const kept = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
        set({ info, unreachable: false, session: kept && kept.door === store.door && kept.did === me ? kept : null });
        if (store.session) await load();
    } catch {
        set({ info: null, unreachable: true, session: null });
    }
}

export { call as libraryCall };
export const libraryDoor = () => store.door;

async function load() {
    const items: LibItem[] = await call('/library/items');
    items.sort((a, b) => b.created.localeCompare(a.created));
    const cids = [...new Set(items.map(item => item.file?.cid).filter(Boolean))];
    const links = cids.length ? await call('/library/tickets', { method: 'POST', body: JSON.stringify({ cids }) }) : {};
    const named: string[] = await call('/library/collections').catch(() => []);
    set({ items, links, named });
    // After the items: reading them is what puts a new item into the tree.
    seeTree(await call('/library/tree'));
    await readIndex().catch(() => undefined);
    await readCatalogue().catch(() => undefined);
}

// ---- The index ----
// Written by a local model at the door; see library/server. Reading it also
// sets the door to work on anything not catalogued yet.
async function readIndex() {
    const seen = await call('/library/index');
    set({ catalog: seen.entries, cataloguing: { on: seen.on, model: seen.model, pending: seen.pending } });
}
async function ask(question: string) {
    const got = await call('/library/ask', { method: 'POST', body: JSON.stringify({ question }) });
    set({ asked: { question, ...got }, byIndex: false, category: null, collection: null, filter: null });
}
// Leave whatever special view is open, then apply the change.
const show = (change: Partial<Store>) => { set({ asked: null, byIndex: false, category: null, collection: null, filter: null, ...change }); mark(); };
// The browser's back button walks the shelf of filed items.
register('filed', () => ({ folder: store.folder, filter: store.filter, byIndex: store.byIndex, category: store.category, collection: store.collection }),
    (was: Pick<Store, 'folder' | 'filter' | 'byIndex' | 'category' | 'collection'>) => set({ asked: null, ...was, folder: !was.folder || store.folders.includes(was.folder) ? was.folder : '' }),
    { folder: '', filter: null, byIndex: false, category: null, collection: null });
const entryOf = (item?: LibItem) => item?.file ? store.catalog[item.file.cid] : undefined;

// ---- The folder tree ----
// Folders are real IPFS directories on the private node, arranged by the door.
const parentOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const lastOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const join = (folder: string, name: string) => folder ? `${folder}/${name}` : name;
const within = (path: string, folder: string) => !folder || path === folder || path.startsWith(`${folder}/`);
function seeTree(tree: { folders: string[]; cid: string }) {
    set({ folders: tree.folders, treeCid: tree.cid, folder: !store.folder || tree.folders.includes(store.folder) ? store.folder : '' });
}
const post = (path: string, body: unknown) => call(path, { method: 'POST', body: JSON.stringify(body) });
async function makeFolder(path: string) { seeTree(await post('/library/folders', { path })); }
async function removeFolder(path: string) {
    seeTree(await call(`/library/folders?path=${encodeURIComponent(path)}`, { method: 'DELETE' }));
    if (store.folder === path) set({ folder: parentOf(path) });
}
async function moveItem(did: string, to: string) { await post('/library/move', { item: did, to }); await load(); }
async function moveFolder(folder: string, to: string, name?: string) {
    const open = store.folder;
    await post('/library/move', { folder, to, name });
    // Stay in the folder that was open, under its new path.
    const dest = join(to, name || lastOf(folder));
    if (within(open, folder)) set({ folder: dest + open.slice(folder.length) });
    await load();
}

// A new collection is kept by the door, so its card is there before anything is filed in it.
async function nameCollection(name: string) {
    set({ collection: name, named: [...new Set([...store.named, name])] });
    set({ named: await call('/library/collections', { method: 'POST', body: JSON.stringify({ name }) }) });
}

// Sign in: the wallet signs a one-time number. No DID is made.
async function signIn(km: Keymaster, did: string) {
    const start = await call('/library/login/start', { method: 'POST', body: JSON.stringify({ did }) });
    const signed = await km.addProof(start.sign);
    const done = await call('/library/login/finish', { method: 'POST', body: JSON.stringify({ signed }) });
    const session = { token: done.token, level: done.level, did };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...session, door: store.door }));
    set({ session });
    await load();
}

function signOut() {
    call('/library/logout', { method: 'POST' }).catch(() => undefined);
    sessionStorage.removeItem(SESSION_KEY);
    set({ session: null, items: [], links: {}, named: [], playing: null });
}

// The owner moves the library to another of their Card Rooms. Everyone else is
// signed out by the door; items stay filed under the room they were added in.
async function moveRoom(room: string) {
    await call('/library/room', { method: 'POST', body: JSON.stringify({ room }) });
    set({ info: store.info && { ...store.info, room }, collection: null, playing: null });
    await load();
}

// The wallet's own Keymaster, pointed at the private node through the door.
const through = () => doorKeymaster(store.door, store.session!.token);
const linkOf = (item?: LibItem) => item?.file && store.links[item.file.cid] ? `${store.door}${store.links[item.file.cid]}&type=${encodeURIComponent(item.file.type)}` : '';

// A small preview, drawn by the door: photos, and an early page of a PDF.
const hasPreview = (item?: LibItem) => !!item?.file && (item.kind === 'photo' || item.file.type === 'application/pdf');
const thumbOf = (item?: LibItem) => hasPreview(item) ? linkOf(item).replace('/library/files/', '/library/thumbs/') : '';

// The preview, or the kind's mark when there is none (or while it is still being drawn).
function Preview({ item, alt = '' }: { item: LibItem; alt?: string }) {
    const src = thumbOf(item);
    const [failed, setFailed] = useState('');
    if (!src || failed === src) return <span>{SHELVES.find(s => s.kind === item.kind)!.mark}</span>;
    return <img src={src} alt={alt} loading="lazy" draggable={false} onError={() => setFailed(src)} />;
}

let lastIncoming = 0;
async function addFiles(files: { file: File; folder: string }[], me: string, note: (text: string, bad?: boolean) => void) {
    const collection = store.collection;
    for (const { file, folder } of files) {
        const entry = { id: ++lastIncoming, name: file.name };
        set({ incoming: [...store.incoming, entry] });
        try {
            const type = file.type || 'application/octet-stream';
            const stored = await call('/library/files', { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } });
            const km = await through();
            const did = await km.createAsset({
                library: {
                    v: 1, room: store.info!.room, kind: kindOf(type), title: file.name.replace(/\.[^.]+$/, ''),
                    file: { cid: stored.cid, bytes: stored.bytes ?? file.size, type, name: file.name },
                    ...(collection ? { collections: [collection] } : {}),
                },
            }, { registry: 'local' });
            // The item lives on the private node. The wallet's own list is for the public table.
            await km.removeFromOwned(did, me).catch(() => undefined);
            await post('/library/move', { item: did, to: folder });
        } catch (error: any) {
            note(`${file.name}: ${String(error?.message || error)}`, true);
        }
        set({ incoming: store.incoming.filter(i => i !== entry) });
        await load().catch(() => undefined);
    }
}

async function change(item: LibItem, next: Partial<LibItem>) {
    const km = await through();
    const { did, by, created, updated, version, folder, name, ...rest } = { ...item, ...next } as any;
    await km.mergeData(item.did, { library: { v: 1, room: store.info!.room, ...rest } });
    await load();
}

// Files dropped from the computer, with the folders they came in.
async function dropped(data: DataTransfer, into: string): Promise<{ file: File; folder: string }[]> {
    const roots = [...data.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean) as any[];
    if (!roots.length) return [...data.files].map(file => ({ file, folder: into }));
    const found: { file: File; folder: string }[] = [];
    const walk = async (entry: any, folder: string) => {
        if (entry.isFile) {
            const file: File = await new Promise((done, failed) => entry.file(done, failed));
            if (!file.name.startsWith('.')) found.push({ file, folder });
        } else if (entry.isDirectory) {
            const reader = entry.createReader();
            for (;;) {
                const batch: any[] = await new Promise((done, failed) => reader.readEntries(done, failed));
                if (!batch.length) break;
                for (const child of batch) await walk(child, join(folder, entry.name));
            }
        }
    };
    for (const root of roots) await walk(root, into);
    return found;
}

const size = (bytes: number) => bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;

function ItemCard({ item, movable, cited }: { item: LibItem; movable: boolean; cited?: boolean }) {
    const g = useGame();
    return (
        <Tile className={`lib-card ${item.file?.type === 'application/pdf' ? 'page' : ''} ${cited ? 'cited' : ''}`} label={item.title} tapOpens onClick={() => g.setLift({ kind: 'libItem', did: item.did })}
            drag={movable ? { type: 'item', value: item.did, zone: 'The spread' } : undefined}>
            <div className="lib-art">
                <Preview item={item} />
            </div>
            <strong>{item.title}</strong>
        </Tile>
    );
}

export default function LibraryTable() {
    const g = useGame();
    const lib = useLibrary();
    const me = g.data.me;
    const picker = useRef<HTMLInputElement>(null);
    const [naming, setNaming] = useState(false);
    const [name, setName] = useState('');
    const [door, setDoor] = useState<string | null>(null);
    const [moving, setMoving] = useState<string | null>(null);

    useEffect(() => { knock(me?.did); }, [lib.door, me?.did]);

    // A library with sources opens on its catalogue; the shelf of filed items is one step away.
    const sources = useCatalogueSources();
    const [onShelf, setOnShelf] = useState(() => localStorage.getItem('cardTable.library.view') === 'shelf');
    useBack('library', onShelf, setOnShelf, false);
    const seeShelf = (shelf: boolean) => { setOnShelf(shelf); localStorage.setItem('cardTable.library.view', shelf ? 'shelf' : 'catalogue'); };
    const catalogue = !!lib.session && sources.length > 0 && !onShelf;
    useEffect(() => { if (!lib.session) forgetCatalogue(); }, [lib.session]);

    const level = lib.session?.level;
    const canAdd = atLeast(level, 'moderator');
    const names = [...new Set([...lib.named, ...lib.items.flatMap(item => item.collections || [])])].sort((a, b) => a.localeCompare(b));
    // The spread shows one of three things: a collection, everything of one kind, or a folder.
    // The spread shows one of: an answer's cards, a collection, the index (by category), everything of one kind, or a folder.
    const view = lib.asked ? 'asked' : lib.collection ? 'collection' : lib.byIndex ? (lib.category ? 'category' : 'index') : lib.filter ? 'kind' : 'folder';
    const byCid = (cid: string) => lib.items.find(item => item.file?.cid === cid);
    const shown = view === 'asked' ? [...lib.asked!.used, ...lib.asked!.hits.filter(cid => !lib.asked!.used.includes(cid))].map(byCid).filter(Boolean) as LibItem[]
        : view === 'index' ? []
        : lib.items.filter(item => view === 'collection' ? item.collections?.includes(lib.collection!) : view === 'category' ? entryOf(item)?.category === lib.category : view === 'kind' ? item.kind === lib.filter : item.folder === lib.folder);
    const categories = [...new Set(lib.items.map(item => entryOf(item)?.category).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b));
    const uncatalogued = lib.items.filter(item => item.file && !entryOf(item)).length;
    const [question, setQuestion] = useState('');
    const [asking, setAsking] = useState(false);
    function submitQuestion() {
        const q = question.trim();
        if (!q || asking) return;
        setAsking(true);
        ask(q).catch(error => g.note(String(error?.message || error), true)).finally(() => setAsking(false));
    }
    // While the door is still cataloguing, look in on it now and then.
    useEffect(() => {
        if (!lib.session || !lib.cataloguing.pending) return;
        const timer = setTimeout(() => readIndex().catch(() => undefined), 8000);
        return () => clearTimeout(timer);
    }, [lib.session, lib.cataloguing, lib.catalog]);
    const inside = view === 'folder' ? lib.folders.filter(path => parentOf(path) === lib.folder) : [];
    const steps = lib.folder ? lib.folder.split('/').map((_, at, parts) => parts.slice(0, at + 1).join('/')) : [];
    const kind = SHELVES.find(s => s.kind === lib.filter);
    const go = (folder: string) => show({ folder });
    const [form, setForm] = useState<'new' | 'rename' | null>(null);
    const [folderName, setFolderName] = useState('');
    const act = (label: string, job: () => Promise<unknown>) => g.run(label, job, false);
    // A card or a folder put on a folder (or on a step of the path) moves there.
    const moveTo = (to: string) => (type: string, value: string) => {
        if (type === 'item') { if (lib.items.find(i => i.did === value)?.folder !== to) act('Moving…', () => moveItem(value, to)); }
        else if (value !== to && parentOf(value) !== to) act('Moving…', () => moveFolder(value, to));
    };
    function submitFolder() {
        const n = folderName.trim().replace(/\//g, ' ');
        if (n && form === 'new') act(`Making ${n}…`, () => makeFolder(join(lib.folder, n)));
        if (n && form === 'rename' && n !== lastOf(lib.folder)) act('Renaming…', () => moveFolder(lib.folder, parentOf(lib.folder), n));
        setForm(null);
        setFolderName('');
    }
    const playing = lib.items.find(item => item.did === lib.playing);
    const queue = useQueue();
    // The owner's other rooms: cards that can be put on Access to move the library there.
    const isOwner = level === 'owner';
    const spare = isOwner ? g.data.rooms.filter(room => room.mine && room.did !== lib.info?.room) : [];
    const movingTo = g.data.rooms.find(room => room.did === moving);

    const take = (files: { file: File; folder: string }[]) => {
        if (files.length && me) addFiles(files, me.did, g.note);
    };
    const filesIn = {
        onDragOver: (e: React.DragEvent) => { if (canAdd && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.currentTarget.classList.add('drop-ready'); } },
        onDragLeave: (e: React.DragEvent) => e.currentTarget.classList.remove('drop-ready'),
        onDrop: (e: React.DragEvent) => {
            e.currentTarget.classList.remove('drop-ready');
            if (!canAdd || !e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            dropped(e.dataTransfer, lib.folder).then(take, error => g.note(String(error?.message || error), true));
        },
    };
    function file(did: string, collection: string) {
        const item = lib.items.find(i => i.did === did);
        if (!item || item.collections?.includes(collection)) return;
        if (item.by !== me?.did) return g.note('Only whoever filed a card can put it in a collection.', true);
        g.run(`Filing under ${collection}…`, () => change(item, { collections: [...(item.collections || []), collection] }), false);
    }
    function useDoor() {
        let url = (door || '').trim();
        try { url = new URL(/^https?:\/\//.test(url) ? url : `http://${url}`).origin; } catch { return g.note("That isn't an address.", true); }
        localStorage.setItem(DOOR_KEY, url);
        setDoor(null);
        set({ door: url, info: null, session: null, items: [], links: {}, named: [], folders: [], folder: '' });
    }

    return (
        <div className={`grid library-grid ${catalogue ? 'cat' : ''}`}>
            {catalogue ? <CatalogueZones onShelf={() => seeShelf(true)} shelved={lib.items.length} admin={atLeast(level, 'admin')} /> : <>
            <section className="zone spread" style={{ gridArea: 'spread' }} aria-label="The spread" {...(lib.session ? filesIn : {})}>
                <header>
                    <h2>The spread</h2>
                    {lib.session && <span>{view === 'asked' ? `${shown.length} closest cards` : view === 'index' ? `Index · ${categories.length} categories` : view === 'category' ? `${lib.category} · ${shown.length}` : view === 'collection' ? `${lib.collection} · ${shown.length}` : view === 'kind' ? `All ${kind!.one}s · ${shown.length}` : `${inside.length ? `${inside.length} ${inside.length === 1 ? 'folder' : 'folders'} · ` : ''}${shown.length} ${shown.length === 1 ? 'card' : 'cards'}`}</span>}
                    {lib.session && <button className="felt-link" onClick={() => g.run('Reading the library…', load, false)}>Deal again</button>}
                    {lib.session && sources.length > 0 && <button className="felt-link" onClick={() => seeShelf(false)}>Catalogue</button>}
                </header>
                <div className="zone-body">
                    {!me ? <p className="felt-note">Draw an identity in the Wallet game first.</p>
                        : lib.unreachable ? <p className="felt-note">No library answers at {lib.door.replace(/^https?:\/\//, '')}. Set its address under Access, or <button className="felt-link" onClick={() => knock(me?.did)}>knock again</button>.</p>
                        : !lib.session ? (
                            <div className="welcome">
                                <h2>{lib.info?.name || 'Library'}</h2>
                                <p>A private shelf. Only people seated in its Card Room can come in.</p>
                                <button className="gold" onClick={() => g.run('Signing in…', () => signIn(g.km, me.did), false)}>Sign in as {me.name}</button>
                            </div>
                        ) : (
                            <>
                                {lib.cataloguing.on && (
                                    <form className="lib-form lib-ask" onSubmit={e => { e.preventDefault(); submitQuestion(); }}>
                                        <input value={question} onChange={e => setQuestion(e.target.value)} placeholder="Ask the library: which books cover steam boilers?" aria-label="Ask the library" maxLength={500} />
                                        <button className="gold" disabled={asking || !question.trim()}>{asking ? 'Looking…' : 'Ask'}</button>
                                    </form>
                                )}
                                {lib.asked && (
                                    <div className="lib-answer" role="status">
                                        <small>{lib.asked.question}</small>
                                        <p>{lib.asked.answer}</p>
                                        <div className="row wrap">
                                            <small>Answered from the index of the whole library by {lib.cataloguing.model}, not from the full text. Gold-edged cards are the ones it relied on.</small>
                                            <button className="felt-link" onClick={() => { show({}); setQuestion(''); }}>Clear</button>
                                        </div>
                                    </div>
                                )}
                                <div className="lib-bar">
                                    <nav className="lib-crumbs" aria-label="Folder path">
                                        <button className={view === 'folder' && !lib.folder ? 'on' : ''} onClick={() => go('')} {...drop(canAdd && ['item', 'folder'], moveTo(''))}>Library</button>
                                        {(view === 'index' || view === 'category') && <span>▸ <button className={view === 'index' ? 'on' : ''} onClick={() => show({ byIndex: true })}>Index</button></span>}
                                        {view === 'category' && <span>▸ <button className="on">{lib.category}</button></span>}
                                        {view === 'asked' && <span>▸ <button className="on">Answer, from every folder</button></span>}
                                        {view !== 'index' && view !== 'category' && view !== 'asked' && steps.map(path => (
                                            <span key={path}>▸ <button className={view === 'folder' && path === lib.folder ? 'on' : ''} onClick={() => go(path)} {...drop(canAdd && ['item', 'folder'], moveTo(path))}>{lastOf(path)}</button></span>
                                        ))}
                                    </nav>
                                    <div className="lib-chips" role="group" aria-label="Show one kind">
                                        {SHELVES.map(s => (
                                            <button key={s.kind} className={view === 'kind' && lib.filter === s.kind ? 'on' : ''} aria-pressed={view === 'kind' && lib.filter === s.kind} title={`All ${s.one}s`} aria-label={`All ${s.one}s`}
                                                onClick={() => show({ filter: view === 'kind' && lib.filter === s.kind ? null : s.kind })}>{s.mark}</button>
                                        ))}
                                        {lib.cataloguing.on && <button className={lib.byIndex ? 'on' : ''} aria-pressed={lib.byIndex} title="Index: by category" aria-label="Index: by category" onClick={() => show({ byIndex: !lib.byIndex })}>☷</button>}
                                    </div>
                                </div>
                                {view === 'folder' && canAdd && (form ? (
                                    <form className="lib-form lib-folder-form" onSubmit={e => { e.preventDefault(); submitFolder(); }}>
                                        <input autoFocus value={folderName} onChange={e => setFolderName(e.target.value)} placeholder="Folder name" aria-label="Folder name" maxLength={80} />
                                        <button className="gold">{form === 'new' ? 'Make it' : 'Rename'}</button>
                                        <button type="button" className="felt-link" onClick={() => setForm(null)}>Leave it</button>
                                    </form>
                                ) : (
                                    <div className="row wrap lib-folder-acts">
                                        <button className="felt-link" onClick={() => { setFolderName(''); setForm('new'); }}>New folder</button>
                                        {lib.folder && <button className="felt-link" onClick={() => { setFolderName(lastOf(lib.folder)); setForm('rename'); }}>Rename this folder</button>}
                                        {lib.folder && !inside.length && !shown.length && <button className="felt-link" onClick={() => act('Removing the folder…', () => removeFolder(lib.folder))}>Remove this folder</button>}
                                    </div>
                                ))}
                                <div className="tray lib-spread">
                                    {inside.map(path => {
                                        const held = lib.items.filter(item => within(item.folder, path));
                                        const count = held.length;
                                        const peek = held.filter(hasPreview).slice(0, 3);
                                        return (
                                            <Tile key={path} className="lib-stack lib-folder" label={`Folder ${lastOf(path)}`} onClick={() => go(path)}
                                                drag={canAdd && !touch ? { type: 'folder', value: path } : undefined}
                                                accepts={canAdd && ['item', 'folder']} onTake={moveTo(path)}>
                                                {peek.length > 0 && <span className={`lib-peek n${peek.length}`} aria-hidden="true">{peek.map(item => <i key={item.did}><Preview item={item} /></i>)}</span>}
                                                <strong>{lastOf(path)}</strong>
                                                <small>{count}</small>
                                            </Tile>
                                        );
                                    })}
                                    {view === 'index' && categories.map(name => (
                                        <Tile key={name} className="lib-stack lib-folder lib-category" label={`Category ${name}`} onClick={() => show({ byIndex: true, category: name })}>
                                            <strong>{name}</strong>
                                            <small>{lib.items.filter(item => entryOf(item)?.category === name).length}</small>
                                        </Tile>
                                    ))}
                                    {shown.map(item => <ItemCard key={item.did} item={item} movable={canAdd || item.by === me.did} cited={view === 'asked' && lib.asked!.used.includes(item.file?.cid || '')} />)}
                                    {view === 'folder' && lib.incoming.map(i => <div key={i.id} className="tile facedown lib-incoming" role="status" aria-label={`Adding ${i.name}`}><span>◆</span></div>)}
                                    {(view === 'index' || view === 'category') && lib.cataloguing.pending > 0 && <p className="felt-note small lib-wide">Cataloguing: {uncatalogued} still to read.</p>}
                                    {!shown.length && !inside.length && !lib.incoming.length && !(view === 'index' && categories.length) && <p className="felt-note small">{view === 'asked' ? 'No cards matched.' : view === 'index' ? 'Nothing has been catalogued yet.' : view === 'category' ? 'Nothing in this category.' : view === 'collection' ? 'Nothing filed here yet.' : view === 'kind' ? `No ${kind!.one}s yet.` : canAdd ? 'Nothing here yet. Drop files or a whole folder here, or use the intake tray.' : 'Nothing here yet.'}</p>}
                                </div>
                            </>
                        )}
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'stacks' }} aria-label="Collections">
                <header><h2>Collections</h2>{lib.session && <span>Cards from any folder</span>}</header>
                <div className="zone-body">
                    <div className="tray">
                        {names.map(n => (
                            <Tile key={n} className={`lib-stack ${lib.collection === n ? 'on' : ''}`} label={`Collection ${n}`}
                                onClick={() => { show({ collection: lib.collection === n ? null : n }); window.dispatchEvent(new CustomEvent('phone-zone', { detail: 'The spread' })); }}
                                accepts={['item']} onTake={(_, did) => file(did, n)}>
                                <strong>{n}</strong>
                                <small>{lib.items.filter(item => item.collections?.includes(n)).length}</small>
                            </Tile>
                        ))}
                        {canAdd && !naming && <Tile className="lib-stack empty" label="New collection" onClick={() => setNaming(true)} accepts={['item']} onTake={() => { setNaming(true); g.note('Name the collection first, then drop the card on it.'); }}><span>+</span><small>New</small></Tile>}
                    </div>
                    {naming && (
                        <form className="lib-form" onSubmit={e => { e.preventDefault(); const n = name.trim(); if (n) { nameCollection(n).catch(error => g.note(String(error?.message || error), true)); g.note(`${n} is open. What you add now is filed there.`); } setNaming(false); setName(''); }}>
                            <input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="Summer 2025" aria-label="Collection name" maxLength={40} />
                            <button className="gold">Open it</button>
                        </form>
                    )}
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'intake' }} aria-label="Intake tray" {...filesIn}>
                <header><h2>Intake tray</h2></header>
                <div className="zone-body">
                    {canAdd ? (
                        <>
                            <button onClick={() => picker.current?.click()}>Add photos, films, music or files</button>
                            <input ref={picker} type="file" multiple hidden onChange={e => { take([...(e.target.files || [])].map(file => ({ file, folder: lib.folder }))); e.target.value = ''; }} />
                            <p className="felt-note small">{lib.incoming.length ? `Adding ${lib.incoming.length}…` : `Goes into ${lib.folder ? lastOf(lib.folder) : 'the top of the library'}${lib.collection ? `, filed under ${lib.collection}` : ''}. Or drop files or folders here.`}</p>
                        </>
                    ) : <p className="felt-note small">{lib.session ? 'Moderators and above can add to the library.' : 'Sign in to see the library.'}</p>}
                </div>
            </section>

            </>}
            <section className="zone" style={{ gridArea: 'access' }} aria-label="Access"
                {...drop(isOwner && ['room'], (_, did) => setMoving(did))}>
                <header><h2>Access</h2>{spare.length > 0 && !movingTo && <span>Put a room card here to move the library</span>}</header>
                <div className="zone-body lib-access">
                    {lib.info && <RoomName did={lib.info.room} />}
                    {lib.treeCid && !movingTo && <span className="felt-note small" title={`The whole library as one IPFS directory: ${lib.treeCid}`}>Tree <code>{lib.treeCid.slice(0, 10)}…{lib.treeCid.slice(-4)}</code></span>}
                    {movingTo ? (
                        <div className="lib-move">
                            <span className="felt-note small">Move this library to <strong>{movingTo.name}</strong>? The shelves will show only what is filed under that room, and everyone else is signed out. What is filed now waits under the current room.</span>
                            <div className="row">
                                <button className="gold" onClick={() => { setMoving(null); g.run(`Moving to ${movingTo.name}…`, () => moveRoom(movingTo.did), false); }}>Move</button>
                                <button className="felt-link" onClick={() => setMoving(null)}>Leave it</button>
                            </div>
                        </div>
                    ) : <span className="felt-note small">Members view · Moderators add · Admins take off the shelf</span>}
                    {movingTo ? null : door === null ? (
                        <div className="row wrap">
                            <button className="felt-link" onClick={() => setDoor(lib.door)}>{lib.door.replace(/^https?:\/\//, '')}</button>
                            {lib.session && <button className="felt-link" onClick={signOut}>Sign out</button>}
                        </div>
                    ) : (
                        <form className="lib-form" onSubmit={e => { e.preventDefault(); useDoor(); }}>
                            <input autoFocus value={door} onChange={e => setDoor(e.target.value)} aria-label="Library address" placeholder="library.example.com" />
                            <button className="gold">Use</button>
                        </form>
                    )}
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'player' }} aria-label="Now playing">
                <header><h2>Now playing</h2>{!queue.length && playing && <span>{playing.title}</span>}</header>
                <div className="zone-body lib-player">
                    {queue.length ? <NowPlaying />
                        : !playing ? <p className="felt-note small">{catalogue ? 'Pick a track on the Music shelves and it plays here, while you go on browsing. Films play on their own card.' : 'Lift a film or a track and play it here.'}</p>
                        : playing.kind === 'film' ? <video key={playing.did} src={linkOf(playing)} controls autoPlay playsInline />
                        : <audio key={playing.did} src={linkOf(playing)} controls autoPlay />}
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'seat' }} aria-label="Your seat">
                <header><h2>Your seat</h2></header>
                <div className="zone-body lib-access">
                    {me && <div className="row"><Crest did={me.did} size={30} /><strong>{me.name}</strong></div>}
                    <span className={`rank-chip ${level ? '' : 'none'}`}>{level ? level[0].toUpperCase() + level.slice(1) : 'Not signed in'}</span>
                    {spare.length > 0 && (
                        <div className="tray lib-rooms" aria-label="Your other rooms">
                            {spare.map(room => (
                                <Tile key={room.did} className="lib-stack lib-room" label={`Room ${room.name}`} drag={{ type: 'room', value: room.did, zone: 'Access' }} onClick={() => setMoving(room.did)}>
                                    <span>⌂</span>
                                    <strong>{room.name}</strong>
                                </Tile>
                            ))}
                        </div>
                    )}
                </div>
            </section>
        </div>
    );
}

function RoomName({ did }: { did: string }) {
    const name = useAuthor(did);
    return <span className="rank-chip" title={did}>{name.replace(/ · Members$/, '')}</span>;
}

// A lifted item: look at it, play it, file it, take it off the shelf.
export function LibItemSlip({ did }: { did: string }) {
    const g = useGame();
    const lib = useLibrary();
    const item = lib.items.find(i => i.did === did);
    const by = useAuthor(item?.by || '');
    const [flipped, setFlipped] = useState(false);
    const [title, setTitle] = useState(item?.title || '');
    const [filing, setFiling] = useState('');
    if (!item) return null;
    const link = linkOf(item);
    const mine = item.by === g.data.me?.did;
    const entry = entryOf(item);
    const names = [...new Set([...lib.named, ...lib.items.flatMap(i => i.collections || [])])].sort((a, b) => a.localeCompare(b));
    const save = (next: Partial<LibItem>, label = 'Saving…') => g.run(label, () => change(item, next), false);
    const toggle = (n: string) => save({ collections: item.collections?.includes(n) ? item.collections.filter(c => c !== n) : [...(item.collections || []), n] });

    // A copy leaves the private library and becomes a card in the seated
    // identity's album, on the wallet's own node. The library item is untouched.
    async function publish() {
        const local = localStorage.getItem('cardTable.keepOnNode') === 'yes' && g.data.registries.includes('local');
        const where = local
            ? 'Your album is set to keep new cards on this node only, so the copy stays on your wallet\'s node.'
            : 'The copy goes on the public network, where anyone with its DID can see it, and it can\'t be taken back from there.';
        if (!(await g.ask(`Put a copy of ${item!.title} in your album? ${where} The library keeps its own.`, local ? 'Sleeve a copy' : 'Publish a copy'))) return;
        const fetched = await g.run('Fetching it from the library…', async () => {
            // With the session, not the picture's link: that answer may sit in the browser's cache without leave to be read by a script.
            const answer = await fetch(`${store.door}/library/files/${item!.file!.cid}`, { headers: { authorization: `Bearer ${store.session!.token}` }, cache: 'no-store' });
            if (!answer.ok) throw new Error('The library could not hand the file over. Sign in again and retry.');
            return answer.blob();
        }, false);
        if (!fetched) return;
        const type = item!.file?.type || 'application/octet-stream';
        const ending = /\.[a-z0-9]{1,5}$/i.exec(item!.file?.name || '')?.[0] || '';
        const name = item!.title.toLowerCase().endsWith(ending.toLowerCase()) ? item!.title : item!.title + ending;
        const made = await sleeveFiles(g, [new File([fetched], name, { type })]);
        if (made?.length) g.note(`${item!.title} is in your album. Find it in the Wallet game.`);
    }

    async function remove() {
        if (mine) {
            if (!(await g.ask(`Remove ${item!.title} from the library? Its record is revoked. The file stays on the private node until it is cleaned up.`, 'Remove'))) return;
            const ok = await g.run('Removing…', async () => { await (await through()).revokeDID(item!.did); await load(); return true; }, false);
            if (ok) g.setLift(null);
        } else {
            if (!(await g.ask(`Take ${item!.title} off the shelves? ${by} filed it, so its record stays on the node, but nobody will see it here.`, 'Take it off'))) return;
            const ok = await g.run('Taking it off…', async () => { await call(`/library/items/${item!.did}`, { method: 'DELETE' }); await load(); return true; }, false);
            if (ok) g.setLift(null);
        }
    }

    return (
        <div className="slip wide lib-slip">
            {flipped ? (
                <dl className="lib-facts">
                    <dt>Filed by</dt><dd>{by}</dd>
                    <dt>On</dt><dd>{new Date(item.created).toLocaleString()}</dd>
                    <dt>Version</dt><dd>{item.version}</dd>
                    <dt>Folder</dt><dd>{item.folder ? `Library ▸ ${item.folder.split('/').join(' ▸ ')}` : 'Library'}</dd>
                    <dt>Item</dt><dd><code>{shortDid(item.did)}</code></dd>
                    {item.file && <><dt>File</dt><dd>{item.file.name || item.file.type} · {size(item.file.bytes)}</dd><dt>CID</dt><dd><code>{item.file.cid.slice(0, 14)}…</code></dd></>}
                    <dt>Kept</dt><dd>On the private node only</dd>
                    {entry && <>
                        <dt>Title</dt><dd>{entry.title}</dd>
                        {(entry.author || entry.year) && <><dt>By</dt><dd>{[entry.author, entry.year].filter(Boolean).join(', ')}</dd></>}
                        <dt>Category</dt><dd>{entry.category}</dd>
                        <dt>Topics</dt><dd>{entry.topics.join(' · ')}</dd>
                        <dt>Summary</dt><dd>{entry.summary}</dd>
                        <dt></dt><dd><small>Catalogue entry written by a local model{entry.read === false ? ' from the file name only' : ''}; it can be wrong.</small></dd>
                    </>}
                </dl>
            ) : (
                <>
                    <div className="lib-view">
                        {item.kind === 'photo' && link && <img src={link} alt={item.title} />}
                        {item.kind === 'film' && link && <video src={link} controls playsInline preload="metadata" />}
                        {item.kind === 'track' && link && <audio src={link} controls preload="metadata" />}
                        {item.kind === 'file' && (item.file?.type === 'application/pdf' ? <span className="lib-page"><Preview item={item} alt={item.title} /></span> : <span className="lib-big">▤</span>)}
                    </div>
                    {mine ? (
                        <form className="lib-form" onSubmit={e => { e.preventDefault(); if (title.trim() && title !== item.title) save({ title: title.trim() }, 'Renaming…'); }}>
                            <input value={title} onChange={e => setTitle(e.target.value)} aria-label="Title" maxLength={80} />
                            {title.trim() !== item.title && <button className="gold">Rename</button>}
                        </form>
                    ) : <h2>{item.title}</h2>}
                    <p>{by} · {new Date(item.created).toLocaleDateString()}{item.file ? ` · ${size(item.file.bytes)}` : ''}</p>
                    <div className="row wrap">
                        {names.map(n => mine
                            ? <button key={n} className={`pill ${item.collections?.includes(n) ? 'on' : ''}`} aria-pressed={!!item.collections?.includes(n)} onClick={() => toggle(n)}>{n}</button>
                            : item.collections?.includes(n) && <span key={n} className="pill on">{n}</span>)}
                    </div>
                    {mine && (
                        <form className="lib-form" onSubmit={e => { e.preventDefault(); const n = filing.trim(); if (n && !item.collections?.includes(n)) toggle(n); setFiling(''); }}>
                            <input value={filing} onChange={e => setFiling(e.target.value)} placeholder="File under a new collection" aria-label="New collection" maxLength={40} />
                            {filing.trim() && <button>File</button>}
                        </form>
                    )}
                    {atLeast(lib.session?.level, 'moderator') && lib.folders.length > 0 && (
                        <label className="lib-form lib-moveto">Folder
                            <select value={item.folder} aria-label="Folder" onChange={e => g.run('Moving…', () => moveItem(item.did, e.target.value), false)}>
                                <option value="">Library</option>
                                {lib.folders.map(path => <option key={path} value={path}>{path.split('/').join(' ▸ ')}</option>)}
                            </select>
                        </label>
                    )}
                    {!mine && <p className="hint">Only {by} can rename this item or put it in collections.</p>}
                </>
            )}
            <div className="row wrap end">
                <button onClick={() => setFlipped(!flipped)}>{flipped ? 'Turn back' : 'Turn over'}</button>
                {(item.kind === 'film' || item.kind === 'track') && <button onClick={() => { set({ playing: item.did }); g.setLift(null); window.dispatchEvent(new CustomEvent('phone-zone', { detail: 'Now playing' })); }}>Play on the table</button>}
                {link && item.file?.type === 'application/pdf' && <a className="button" href={link} target="_blank" rel="noreferrer">Open</a>}
                {link && <a className="button" href={`${link}`} download={item.file?.name || item.title} target="_blank" rel="noreferrer">Save a copy</a>}
                {link && g.data.me && <button onClick={publish}>Copy to my album</button>}
                {touch && (mine || atLeast(lib.session?.level, 'moderator')) && (
                    <button onClick={() => { g.setLift(null); hold({ type: 'item', value: item.did, zone: 'The spread', label: item.title }); }}>Pick up to move</button>
                )}
                {(mine || atLeast(lib.session?.level, 'admin')) && <button className="danger" onClick={remove}>{mine ? 'Remove' : 'Take off the shelf'}</button>}
                <button onClick={() => g.setLift(null)}>Put down</button>
            </div>
        </div>
    );
}
