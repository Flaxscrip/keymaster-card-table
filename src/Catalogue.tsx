// The Library's catalogue: every book in the library's sources, found by
// searching or by walking the shelves. A source is a folder on a drive that
// the door reads in place; nothing here has an Archon record until a member
// shelves it. See library/server/src/catalogue.mjs.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useGame } from './game';
import { Tile } from './CardRoom';
import { libraryCall, libraryDoor } from './Library';
import { amend, mark, register } from './back';

interface Source { id: string; name: string; kind: string; episodes: number | null; years: number; books: number; authors: number; series: number; tags: number; topics: number; vectors: number; looked: number; withText: number | null; textPages: number | null; online: boolean; publish: boolean; read: string | null }
interface Book { id: number; source: string; title: string; authors: string; series: string; seriesIndex: number | null; year: number | null; topic: string; cover: boolean; shelved: boolean; part?: number; episodes?: number; seconds?: number | null; pages?: number; first?: number }
interface Detail extends Omit<Book, 'pages'> {
    description: string; tags: string[]; sourceName: string; kind: string; publish: boolean; online: boolean; files: { format: string; bytes: number }[];
    minutes: number | null; pages: number | null; textPages: number | null; looked: boolean; recognised: boolean; inside: { pages: number; hits: { n: number; text: string }[] } | null;
}
type By = 'topic' | 'author' | 'series' | 'tag' | 'year';
type Many = 'topics' | 'authors' | 'series' | 'tags' | 'years';
const BY: { by: By; label: string; many: Many }[] = [{ by: 'topic', label: 'By topic', many: 'topics' }, { by: 'author', label: 'By author', many: 'authors' }, { by: 'series', label: 'By series', many: 'series' }, { by: 'tag', label: 'By tag', many: 'tags' }, { by: 'year', label: 'By year', many: 'years' }];
// A video source has the same shelves under other names.
const KIND_BY: Record<string, Partial<Record<By, { label: string; many: string }>>> = {
    video: { topic: { label: 'By section', many: 'sections' }, author: { label: 'By director', many: 'directors' }, series: { label: 'By show or set', many: 'shows and sets' }, tag: { label: 'By genre', many: 'genres' } },
    music: { author: { label: 'By artist', many: 'artists' }, series: { label: 'By album', many: 'albums' }, tag: { label: 'By genre', many: 'genres' } },
};
const length = (seconds?: number | null) => seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
const named = (by: By, kind?: string) => KIND_BY[kind || '']?.[by] || { label: BY.find(entry => entry.by === by)!.label, many: BY.find(entry => entry.by === by)!.many as string };
const episodeOf = (index: number | null) => index == null ? '' : index >= 1000 ? `S${Math.floor(index / 1000)} E${index % 1000}` : `Extra ${index}`;
type Mode = 'words' | 'inside' | 'meaning';
const PAGE = 48;

interface Cat {
    info: { key: string; at: number; meaning: boolean; sources: Source[] } | null;
    source: string;                       // '' is every source
    walk: By | null;                      // looking along the shelf labels, not at books
    pick: { by: By; name: string } | null;
    q: string;
    mode: Mode;
    deep: boolean;                        // an inside search that stopped at the best pages
    queue: Book[]; playAt: number;        // the tracks lined up in Now playing, and which one is on
    books: Book[]; shelves: { name: string; books: number }[]; total: number; closest: boolean;
    loading: boolean; error: string;
}
let cat: Cat = { info: null, source: '', walk: null, pick: null, q: '', mode: 'words', deep: false, queue: [], playAt: 0, books: [], shelves: [], total: 0, closest: false, loading: false, error: '' };
const watchers = new Set<() => void>();
const put = (change: Partial<Cat>) => { cat = { ...cat, ...change }; watchers.forEach(watch => watch()); };
const useCat = () => useSyncExternalStore(watch => { watchers.add(watch); return () => { watchers.delete(watch); }; }, () => cat);

// Whether this library has a catalogue at all; the Library table asks before offering it.
export async function readCatalogue() {
    const seen = await libraryCall('/library/catalogue');
    put({ info: seen.sources?.length ? { key: seen.key, at: Date.now(), meaning: !!seen.meaning, sources: seen.sources } : null });
    return cat.info;
}
export const forgetCatalogue = () => put({ info: null, books: [], shelves: [], total: 0, queue: [], playAt: 0 });
export const useCatalogueSources = () => useCat().info?.sources || [];

const query = (extra: Record<string, string | number>) => {
    const parts: Record<string, string> = {};
    if (cat.source) parts.source = cat.source;
    for (const [name, value] of Object.entries(extra)) if (value !== '') parts[name] = String(value);
    return new URLSearchParams(parts).toString();
};
let asked = 0;
async function deal(more = false) {
    const mine = ++asked, offset = more ? (cat.walk ? cat.shelves.length : cat.books.length) : 0;
    put({ loading: true, error: '' });
    try {
        // The key for covers and files runs out after some hours.
        if (cat.info && Date.now() - cat.info.at > 4 * 3600_000) await readCatalogue();
        if (cat.walk) {
            const got = await libraryCall(`/library/catalogue/shelves?${query({ by: cat.walk, q: cat.q.trim(), offset, limit: 96 })}`);
            if (mine === asked) put({ shelves: more ? [...cat.shelves, ...got.shelves] : got.shelves, total: got.total, books: [], closest: false, loading: false });
        } else {
            const got = await libraryCall(`/library/catalogue/books?${query({ q: cat.q.trim(), mode: cat.q.trim() ? cat.mode : '', ...(cat.pick ? { [cat.pick.by]: cat.pick.name } : {}), offset, limit: PAGE })}`);
            if (mine === asked) put({ books: more ? [...cat.books, ...got.books] : got.books, total: got.total, closest: !!got.closest, deep: !!got.deep, shelves: [], loading: false });
        }
    } catch (error) {
        if (mine === asked) put({ loading: false, error: String((error as Error)?.message || error) });
    }
}
// Go somewhere on the shelves. Changing place clears what was typed, unless told to keep it.
function go(change: Partial<Cat>, keep = false) {
    put({ walk: null, pick: null, ...(keep ? {} : { q: '' }), ...change });
    deal();
    mark();
}
// The browser's back button walks the shelves too.
register('shelves', () => ({ source: cat.source, walk: cat.walk, pick: cat.pick, q: cat.q, mode: cat.mode }),
    (was: Pick<Cat, 'source' | 'walk' | 'pick' | 'q' | 'mode'>) => { put(was); if (cat.info) deal(); },
    { source: '', walk: null, pick: null, q: '', mode: 'words' });

const hue = (text: string) => [...text].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);
type Faced = Pick<Book, 'id' | 'title' | 'cover'>;
const coverLink = (book: Faced) => book.cover && cat.info ? `${libraryDoor()}/library/catalogue/covers/${book.id}?k=${cat.info.key}` : '';
function Cover({ book }: { book: Faced }) {
    const [broken, setBroken] = useState(false);
    const link = coverLink(book);
    return link && !broken
        ? <img src={link} alt="" loading="lazy" onError={() => setBroken(true)} />
        : <span className="cat-blank" style={{ background: `hsl(${hue(book.title)} 32% 34%)` }}>{(book.title.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase()}</span>;
}

export function CatalogueZones({ onShelf, shelved, admin }: { onShelf: () => void; shelved: number; admin: boolean }) {
    const g = useGame();
    const c = useCat();
    const sources = c.info?.sources || [];
    const every = sources.reduce((sum, source) => sum + source.books, 0);
    const toSpread = () => window.dispatchEvent(new CustomEvent('phone-zone', { detail: 'Found' }));

    useEffect(() => { if (cat.info && !cat.books.length && !cat.shelves.length && !cat.loading) deal(); }, [c.info]);
    // Typing searches by itself after a short pause.
    const [typed, setTyped] = useState(c.q);
    useEffect(() => { setTyped(c.q); }, [c.q]);
    useEffect(() => {
        if (typed === cat.q) return;
        const timer = setTimeout(() => { put({ q: typed }); deal(); amend(); }, 320);
        return () => clearTimeout(timer);
    }, [typed]);

    const here = sources.find(source => source.id === c.source), sourceName = here?.name;
    const kindOf = (id: string) => sources.find(source => source.id === id)?.kind;
    const many = c.walk ? named(c.walk, here?.kind).many : '';
    const parts = c.pick?.by === 'series' && c.books.some(book => book.part === 1);
    const things = here?.kind === 'video' ? (parts ? ['episode', 'episodes'] : ['title', 'titles']) : here?.kind === 'music' ? (parts ? ['track', 'tracks'] : ['album', 'albums']) : ['book', 'books'];
    // Tracks are played, not lifted: the ones dealt here line up in Now playing from the one picked.
    const tracks = c.books.filter(book => book.part === 1 && kindOf(book.source) === 'music');
    const play = (book: Book) => put({ queue: tracks, playAt: Math.max(0, tracks.findIndex(track => track.id === book.id)) });
    const left = c.walk ? c.total - c.shelves.length : c.total - c.books.length;
    const count = c.loading && !c.books.length && !c.shelves.length ? 'Looking…'
        : c.walk ? `${c.total.toLocaleString()} ${many}`
        : c.closest ? `The ${c.total} closest by meaning`
        : `${c.total.toLocaleString()} ${c.total === 1 ? things[0] : things[1]}${c.q.trim() && c.mode === 'inside' ? (c.deep ? ' with the best pages; more may match' : ' with these words inside') : ''}`;
    const anyText = sources.some(source => (source.textPages || 0) > 0);
    const modes: { mode: Mode; label: string }[] = [{ mode: 'words', label: 'Titles' }, ...(anyText ? [{ mode: 'inside' as Mode, label: 'Inside books' }] : []), ...(c.info?.meaning ? [{ mode: 'meaning' as Mode, label: 'By meaning' }] : [])];

    return (
        <>
            <section className="zone" style={{ gridArea: 'shelves' }} aria-label="Shelves">
                <header><h2>Shelves</h2></header>
                <div className="zone-body cat-shelves">
                    {sources.length > 1 && <button className={!c.source && !c.walk && !c.pick ? 'on' : ''} onClick={() => { go({ source: '' }); toSpread(); }}><span>Everything</span><span>{every.toLocaleString()}</span></button>}
                    {sources.map(source => (
                        <div key={source.id} className="cat-source">
                            <button className={`head ${c.source === source.id && !c.walk && !c.pick ? 'on' : ''}`} onClick={() => { go({ source: source.id }); toSpread(); }}>
                                <span>{source.name}{!source.online && ' · away'}</span><span>{source.books.toLocaleString()}</span>
                            </button>
                            {BY.filter(entry => source[entry.many] > 0).map(entry => (
                                <button key={entry.by} className={c.source === source.id && (c.walk === entry.by || c.pick?.by === entry.by) ? 'on' : ''} onClick={() => { go({ source: source.id, walk: entry.by }); toSpread(); }}>
                                    <span>{named(entry.by, source.kind).label}</span><span>{source[entry.many].toLocaleString()}</span>
                                </button>
                            ))}
                        </div>
                    ))}
                    <div className="cat-source">
                        <button className="head" onClick={onShelf}><span>Shelved</span><span>{shelved.toLocaleString()}</span></button>
                    </div>
                    {admin && <div className="cat-source"><button className="head" onClick={() => g.setLift({ kind: 'workshop' })}><span>Workshop</span><span>⚙</span></button></div>}
                    <p className="felt-note small">Everything here is read in place from its drive. Shelved ones also have an Archon record.</p>
                </div>
            </section>

            <section className="zone spread" style={{ gridArea: 'spread' }} aria-label="Found">
                <header>
                    <h2>Found</h2>
                    <span>{count}</span>
                </header>
                <div className="zone-body">
                    <form className="lib-form cat-search" role="search" onSubmit={e => { e.preventDefault(); put({ q: typed }); deal(); amend(); }}>
                        <input type="search" value={typed} onChange={e => setTyped(e.target.value)} maxLength={300} aria-label={c.walk ? `Find among the ${many}` : 'Search the catalogue'}
                            placeholder={c.walk ? `Find among the ${many}` : c.mode === 'meaning' ? 'Describe the book: a lonely robot learning to be human' : c.mode === 'inside' ? 'Words from inside the books: marbled paper edges' : here?.kind === 'video' ? 'Title, director, show, genre or a word from the plot' : here?.kind === 'music' ? 'Track, album, artist or genre' : 'Title, author, series, topic, tag or a word from the description'} />
                        {!c.walk && modes.length > 1 && (
                            <div className="cat-modes" role="group" aria-label="Where to search">
                                {modes.map(one => <button key={one.mode} type="button" className={`pill ${c.mode === one.mode ? 'on' : ''}`} aria-pressed={c.mode === one.mode} onClick={() => { put({ mode: one.mode }); if (cat.q.trim()) deal(); amend(); }}>{one.label}</button>)}
                            </div>
                        )}
                    </form>
                    <div className="lib-crumbs cat-where">
                        <button className={!c.walk && !c.pick ? 'on' : ''} onClick={() => go({ source: c.source })}>{sourceName || 'Everything'}</button>
                        {(c.walk || c.pick) && <>▸<button className={c.walk ? 'on' : ''} onClick={() => go({ source: c.source, walk: (c.walk || c.pick!.by) })}>{named(c.walk || c.pick!.by, here?.kind).label}</button></>}
                        {c.pick && <>▸<button className="on" onClick={() => go({ source: c.source, pick: c.pick })}>{c.pick.name}</button></>}
                        {parts && tracks.length > 0 && <button className="pill on" onClick={() => play(tracks[0])}>▶ Play all</button>}
                    </div>
                    {c.error ? <p className="felt-note">{c.error} <button className="felt-link" onClick={() => deal()}>Try again</button></p>
                        : !c.loading && !c.total ? <p className="felt-note">{c.q.trim() ? `Nothing found for "${c.q.trim()}"${c.walk ? '.' : c.mode === 'words' && anyText ? '. Try Inside books.' : c.mode !== 'meaning' && c.info?.meaning ? '. Try By meaning.' : '.'}` : 'Nothing here yet. The workshop fills the catalogue.'}</p>
                        : (
                            <div className={`tray lib-spread cat-found ${c.loading ? 'dim' : ''}`}>
                                {c.walk
                                    ? c.shelves.map(shelf => (
                                        <Tile key={shelf.name} className="lib-stack cat-label" label={`${shelf.name}, ${shelf.books} books`} onClick={() => go({ source: c.source, pick: { by: c.walk!, name: shelf.name } })}>
                                            <strong>{shelf.name}</strong>
                                            <small>{shelf.books}</small>
                                        </Tile>
                                    ))
                                    : c.books.map(book => (
                                        // A show is a stack: picking it up deals its episodes.
                                        <Tile key={book.id} className={`lib-card cat-book ${book.shelved ? 'shelved' : ''} ${book.part === 2 ? 'cat-show' : ''} ${book.part === 1 ? 'cat-episode' : ''}`} label={`${book.title}, ${book.authors}`}
                                            onClick={() => book.part === 2 ? go({ source: book.source, pick: { by: 'series', name: book.series || book.title } }) : book.part === 1 && kindOf(book.source) === 'music' ? play(book) : g.setLift({ kind: 'book', id: book.id })}>
                                            <div className="lib-art"><Cover book={book} /></div>
                                            <strong>{book.title}</strong>
                                            <small>{kindOf(book.source) === 'music' ? (book.part === 2 ? `${book.authors} · ${book.episodes} ${book.episodes === 1 ? 'track' : 'tracks'}` : `${parts ? `${(book.seriesIndex || 0) % 1000}. ` : ''}${book.authors}${book.seconds ? ` · ${length(book.seconds)}` : ''}`)
                                                : book.part === 2 ? `${book.episodes} episodes` : book.part === 1 ? `${c.pick?.by === 'series' ? '' : `${book.series} · `}${episodeOf(book.seriesIndex)}`
                                                : kindOf(book.source) === 'video' ? [book.year, book.authors].filter(Boolean).join(' · ') : book.pages ? `${book.pages}${c.deep && book.pages > 20 ? '+' : ''} ${book.pages === 1 ? 'page' : 'pages'}` : `${c.pick?.by === 'series' && book.seriesIndex != null ? `No. ${book.seriesIndex} · ` : ''}${book.authors || [book.year, c.pick?.by === 'topic' ? '' : book.topic].filter(Boolean).join(' · ')}`}</small>
                                        </Tile>
                                    ))}
                                {left > 0 && <Tile className="lib-stack empty cat-more" label="Deal more" onClick={() => deal(true)}><strong>Deal more</strong><small>{left.toLocaleString()} left</small></Tile>}
                            </div>
                        )}
                </div>
            </section>
        </>
    );
}

// ---- Now playing: music from the catalogue ----
// One track after another, in the strip at the foot of the Library. It keeps
// playing while the shelves are walked. One audio element is kept for the
// whole queue: a phone or tablet lets it carry on to the next track by itself
// only if it is the element the listener started.
export const useQueue = () => useCat().queue;
export function NowPlaying() {
    const c = useCat();
    const audio = useRef<HTMLAudioElement>(null);
    const track = c.queue[c.playAt];
    const move = (by: number) => { const to = cat.playAt + by; if (to >= 0 && to < cat.queue.length) put({ playAt: to }); };
    useEffect(() => {
        const player = audio.current;
        if (!player || !track) return;
        player.src = `${libraryDoor()}/library/catalogue/files/${track.id}/any?k=${cat.info?.key || ''}`;
        player.play().catch(() => { /* the browser wants a tap first: the controls are there */ });
        // The lock screen and headset buttons.
        if ('mediaSession' in navigator) {
            navigator.mediaSession.metadata = new MediaMetadata({ title: track.title, artist: track.authors, album: track.series.split(' · ').slice(1).join(' · '), artwork: coverLink(track) ? [{ src: coverLink(track) }] : [] });
            navigator.mediaSession.setActionHandler('nexttrack', () => move(1));
            navigator.mediaSession.setActionHandler('previoustrack', () => move(-1));
        }
    }, [track?.id]);
    if (!track) return null;
    return (
        <div className="cat-playing">
            <div className="cat-playing-art"><Cover book={track} /></div>
            <div className="cat-playing-what">
                <strong>{track.title}</strong>
                <small>{track.authors} · {c.playAt + 1} of {c.queue.length}</small>
                <div className="row">
                    <button disabled={c.playAt === 0} aria-label="Previous track" onClick={() => move(-1)}>⏮</button>
                    <button disabled={c.playAt >= c.queue.length - 1} aria-label="Next track" onClick={() => move(1)}>⏭</button>
                    <button aria-label="Stop and clear" onClick={() => put({ queue: [], playAt: 0 })}>✕</button>
                </div>
            </div>
            <audio ref={audio} controls onEnded={() => move(1)} />
        </div>
    );
}

// ---- The workshop card ----
// Where each source stands, and the controls for the long text-recognition run.
interface Standing {
    state: { running: boolean; stage?: string; book?: string; topic?: string; page?: number; pages?: number; pace?: number; left?: number; books?: number; read?: number; second?: number; waiting?: string; at?: number };
    nights: boolean; order: string[]; busy: boolean;
    sources: { id: string; name: string; kind: string; online: boolean; books: number; whole: number; looked: number; vectors: number; withText: number | null; recognised: number; recognisedPages: number; waiting: number | null; waitingPages: number; topics: { name: string; books: number; pages: number }[] }[];
}
function Bar({ label, done, of, unit = '' }: { label: string; done: number; of: number; unit?: string }) {
    return (
        <>
            <span>{label}</span>
            <span className="cat-bar"><i style={{ width: `${of ? Math.min(100, done / of * 100) : 0}%` }} /></span>
            <span>{done.toLocaleString()}{of !== done ? ` of ${of.toLocaleString()}` : ''}{unit}</span>
        </>
    );
}
const span = (minutes: number) => minutes < 90 ? `${Math.max(1, Math.round(minutes))} min` : minutes < 36 * 60 ? `${Math.round(minutes / 60)} hours` : `${(minutes / 1440).toFixed(1)} days`;
export function WorkshopSlip() {
    const g = useGame();
    const [seen, setSeen] = useState<Standing | null>(null);
    const [failed, setFailed] = useState('');
    const [adding, setAdding] = useState('');
    useEffect(() => {
        let live = true;
        const look = () => libraryCall('/library/catalogue/workshop').then(got => { if (live) { setSeen(got); setFailed(''); } }).catch(error => { if (live) setFailed(String(error?.message || error)); });
        look();
        const timer = setInterval(look, 5000);
        return () => { live = false; clearInterval(timer); };
    }, []);
    const tell = (body: Record<string, unknown>) => libraryCall('/library/catalogue/workshop', { method: 'POST', body: JSON.stringify(body) }).then(setSeen).catch(error => g.note(String(error?.message || error), true));
    if (!seen) return <div className="slip"><p>{failed || 'Looking into the workshop…'}</p><div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div></div>;

    const { state } = seen;
    const waitingPages = seen.sources.reduce((sum, source) => sum + source.waitingPages, 0), waitingBooks = seen.sources.reduce((sum, source) => sum + (source.waiting || 0), 0);
    const topics = seen.sources.flatMap(source => source.topics).filter(topic => topic.name);
    const first = seen.order.filter(name => topics.some(topic => topic.name === name));
    return (
        <div className="slip wide cat-workshop">
            <h2>Workshop</h2>
            {seen.sources.map(source => (
                <div key={source.id} className="cat-stand">
                    <strong>{source.name}{!source.online && ' · drive away'}</strong>
                    <div className="cat-bars">
                        <Bar label="Details" done={source.books} of={source.books} />
                        {!['video', 'music'].includes(source.kind) && <Bar label="Looked inside" done={source.looked} of={source.books} />}
                        {source.kind !== 'music' && <Bar label="Meaning-vectors" done={source.vectors} of={source.whole} />}
                        {source.kind === 'folders' && <Bar label="Scans recognised" done={source.recognised} of={source.recognised + (source.waiting || 0)} />}
                    </div>
                    {!['video', 'music'].includes(source.kind) && <p className="hint">
                        {(source.withText || 0).toLocaleString()} books came with text inside
                        {source.kind === 'folders' && `, ${source.recognised.toLocaleString()} were scans now recognised (${source.recognisedPages.toLocaleString()} pages), ${(source.waiting || 0).toLocaleString()} scans wait (${source.waitingPages.toLocaleString()} pages)`}.
                    </p>}
                </div>
            ))}
            <div className="cat-stand">
                <strong>Text recognition</strong>
                <p className="who">
                    {state.running
                        ? state.waiting === 'night' ? 'Waiting for night (10 pm to 7 am).'
                            : <>Reading <b>{state.book}</b>{state.topic ? ` (${state.topic})` : ''}, page {state.page?.toLocaleString()} of {state.pages?.toLocaleString()}. {state.pace ? `${state.pace} pages a minute; about ${span(waitingPages / state.pace)} left at this pace.` : ''}</>
                        : seen.busy ? 'A workshop is still looking inside the books. Recognition can start when it has finished.'
                        : waitingBooks ? `Stopped. ${waitingBooks.toLocaleString()} scanned books wait, ${waitingPages.toLocaleString()} pages. A stopped run carries on where it left off.` : 'Nothing waits for recognition.'}
                </p>
                <div className="row wrap">
                    {state.running ? <button onClick={() => tell({ action: 'pause' })}>Pause</button> : <button className="gold" disabled={!waitingBooks || seen.busy} onClick={() => tell({ action: 'start' })}>Start</button>}
                    <button className={`pill ${seen.nights ? 'on' : ''}`} aria-pressed={seen.nights} onClick={() => tell({ action: 'nights', on: !seen.nights })}>Nights only</button>
                </div>
                {topics.length > 0 && (
                    <>
                        <p className="hint">Topics are read in this order, then the rest from A to Z.</p>
                        <div className="row wrap">
                            {first.map((name, at) => <button key={name} className="pill on" title="Take out of the order" onClick={() => tell({ action: 'order', topics: first.filter(other => other !== name) })}>{at + 1}. {name} ✕</button>)}
                            <select value={adding} aria-label="Add a topic to read first" onChange={e => { if (e.target.value) tell({ action: 'order', topics: [...first, e.target.value] }); setAdding(''); }}>
                                <option value="">Add a topic to read first…</option>
                                {topics.filter(topic => !first.includes(topic.name)).map(topic => <option key={topic.name} value={topic.name}>{topic.name} · {topic.books} books, {topic.pages.toLocaleString()} pages</option>)}
                            </select>
                        </div>
                    </>
                )}
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// ---- The player ----
// The door says how a video can be shown. One a browser plays as it is comes
// straight from its file. Any other is prepared by the door while it plays and
// arrives as a stream with no end in sight, so it has its own bar for moving about.
interface Watch { how: 'direct' | 'repack' | 'convert'; duration: number; picture: string; sound: string; height: number; format: string; hls?: string }
const clock = (seconds: number) => `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(Math.floor(seconds) % 60).padStart(2, '0')}`;
// What this browser can do, asked of the browser itself. Safari, and every
// browser on an iPhone or iPad, plays HLS (a list of short pieces) and refuses
// one long stream; the others are the other way round.
const can = (type: string) => !!document.createElement('video').canPlayType(type);
const applePad = () => /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
function Player({ id, file }: { id: number; file: string }) {
    const [plan, setPlan] = useState<Watch | null>(null);
    const [src, setSrc] = useState('');
    const [failed, setFailed] = useState('');
    const [from, setFrom] = useState(0);       // where in the video the stream being shown starts
    const [at, setAt] = useState(0);           // where the bar is
    const [held, setHeld] = useState(false);
    const [pieces, setPieces] = useState(() => can('application/vnd.apple.mpegurl'));
    const noHevc = !can('video/mp4; codecs="hvc1.1.6.L120.90"');
    useEffect(() => {
        let live = true;
        const ask = [pieces ? 'hls=1' : '', `t=${from}`, noHevc ? 'v=h264' : ''].filter(Boolean).join('&');
        libraryCall(`/library/catalogue/watch/${id}?${ask}`).then((got: Watch) => {
            if (!live) return;
            setPlan(got);
            setSrc(got.how === 'direct' ? file : got.hls ? `${libraryDoor()}${got.hls}` : `${libraryDoor()}/library/catalogue/stream/${id}?k=${cat.info?.key || ''}&${ask}`);
        }).catch(error => { if (live) setFailed(String(error?.message || error)); });
        return () => { live = false; };
    }, [id, from, pieces]);
    // A player app on the tablet or phone plays anything, straight from the file.
    const outside = applePad() && <a className="button" href={`vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(file)}`}>Open in VLC</a>;
    if (failed) return <div className="cat-player"><p className="hint">{failed}</p>{outside}</div>;
    if (!plan || !src) return <p className="hint">Looking at the video…</p>;
    const broke = () => {
        // Pieces didn't play: try the one long stream before giving up.
        if (plan.hls && pieces) { setSrc(''); setPieces(false); return; }
        setFailed(`This browser could not play the video${outside ? '. Open it in VLC (a free player app), or save the file.' : '. Save the file and open it in a player.'}`);
    };
    if (plan.how === 'direct') return <div className="cat-player"><video src={src} controls autoPlay playsInline onError={broke} />{outside && <div className="row end">{outside}</div>}</div>;
    const converted = plan.how === 'convert' || (plan.picture === 'hevc' && noHevc);
    return (
        <div className="cat-player">
            <video key={src} src={src} controls autoPlay playsInline onTimeUpdate={e => { if (!held) setAt(from + e.currentTarget.currentTime); }} onError={broke} />
            <div className="cat-seek">
                <span>{clock(at)}</span>
                <input type="range" min={0} max={Math.max(1, plan.duration)} step={1} value={Math.min(at, plan.duration)} aria-label="Move to another place in the video"
                    onPointerDown={() => setHeld(true)} onChange={e => setAt(Number(e.target.value))}
                    onPointerUp={e => { setHeld(false); setFrom(Number(e.currentTarget.value)); }} onKeyUp={e => setFrom(Number(e.currentTarget.value))} />
                <span>{clock(plan.duration)}</span>
            </div>
            <p className="hint">{converted ? 'Being converted as it plays' : 'Being repacked as it plays'} ({plan.format}, {plan.picture}{plan.sound ? `, ${plan.sound}` : ''}). Use this bar to move about; the player's own bar only reaches what has arrived.</p>
            {outside && <div className="row end">{outside}</div>}
        </div>
    );
}

const size = (bytes: number) => bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;

export function BookSlip({ id }: { id: number }) {
    const g = useGame();
    const c = useCat();
    const [book, setBook] = useState<Detail | null>(null);
    const [failed, setFailed] = useState('');
    const [all, setAll] = useState(false);
    const [watching, setWatching] = useState(false);
    useEffect(() => {
        setBook(null); setFailed(''); setAll(false); setWatching(false);
        const words = cat.mode === 'inside' ? cat.q.trim() : '';
        libraryCall(`/library/catalogue/books/${id}${words ? `?q=${encodeURIComponent(words)}` : ''}`).then(setBook).catch(error => setFailed(String(error?.message || error)));
    }, [id]);
    if (failed) return <div className="slip"><p>{failed}</p><div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div></div>;
    if (!book) return <div className="slip"><p>Fetching the book…</p></div>;

    const jump = (by: By, name: string) => { g.setLift(null); go({ source: book.source, pick: { by, name } }); };
    const link = (format: string) => `${libraryDoor()}/library/catalogue/files/${book.id}/${format}?k=${c.info?.key || ''}`;
    const long = book.description.length > 420;
    const pdf = book.files.some(file => file.format === 'PDF');
    const video = book.kind === 'video', by = (which: By) => named(which, book.kind).label.replace(/^By /, '');
    // What the catalogue knows of the words inside this book.
    const text = !book.looked ? '' : book.recognised ? 'A scan: its text was read by text recognition, so expect some misread words.' : !book.textPages ? (pdf ? 'A scan with no text inside yet: it waits for text recognition, so a search inside books can\'t find it.' : '')
        : pdf && book.pages && book.textPages < book.pages * 0.6 ? `Text on ${book.textPages.toLocaleString()} of ${book.pages.toLocaleString()} pages; the rest are scans waiting for text recognition.` : '';
    return (
        <div className="slip wide lib-slip cat-slip">
            <div className="cat-top">
                {!watching && <div className="cat-cover"><Cover book={book} /></div>}
                <div className="cat-facts">
                    <h2>{book.title}</h2>
                    <p>
                        {book.authors.split(' & ').filter(Boolean).map((name, at) => <span key={name}>{at > 0 && ' & '}<button className="link" onClick={() => jump('author', name)}>{name}</button></span>)}
                        {book.year ? ` · ${book.year}` : ''}{book.minutes ? ` · ${book.minutes} min` : ''}
                    </p>
                    {book.topic && <p><button className="link" onClick={() => jump('topic', book.topic)}>{book.topic}</button></p>}
                    {book.series && <p><button className="link" onClick={() => jump('series', book.series)}>{book.series}</button>{book.seriesIndex != null ? (book.part === 1 ? ` · ${episodeOf(book.seriesIndex)}` : video ? '' : `, no. ${book.seriesIndex}`) : ''}</p>}
                    <p className="hint">{book.sourceName}{book.pages && pdf ? ` · ${book.pages.toLocaleString()} pages` : ''}{book.files.length ? ` · ${book.files.map(file => `${file.format} ${size(file.bytes)}`).join(' · ')}` : ''}</p>
                </div>
            </div>
            {watching && <Player id={book.id} file={link(book.files[0].format)} />}
            {book.description && <p className="cat-about">{all || !long ? book.description : `${book.description.slice(0, 400)}… `}{long && !all && <button className="link" onClick={() => setAll(true)}>more</button>}</p>}
            {book.inside && (
                <div className="cat-hits">
                    <strong>{book.inside.pages ? `Found on ${book.inside.pages.toLocaleString()} ${book.inside.pages === 1 ? (pdf ? 'page' : 'part') : (pdf ? 'pages' : 'parts')}` : 'Not found inside this book'}</strong>
                    {book.inside.hits.map(hit => (
                        <p key={hit.n}>
                            {pdf && book.online ? <a href={`${link('PDF')}#page=${hit.n}`} target="_blank" rel="noreferrer">p. {hit.n}</a> : <span>{pdf ? `p. ${hit.n}` : `part ${hit.n}`}</span>}
                            {' '}{hit.text.split(/[\u0001\u0002]/).map((piece, at) => at % 2 ? <mark key={at}>{piece}</mark> : piece)}
                        </p>
                    ))}
                </div>
            )}
            {text && <p className="hint">{text}</p>}
            {book.tags.length > 0 && (
                <div className="row wrap">
                    {book.tags.slice(0, 14).map(tag => <button key={tag} className="pill" onClick={() => jump('tag', tag)}>{tag}</button>)}
                </div>
            )}
            <p className="hint">
                {!book.online ? `${book.sourceName} is away: its drive is not connected, so the book can't be opened now.`
                    : book.shelved ? 'Shelved: this book has an Archon record.'
                    : `In the catalogue only: ${video ? 'played' : 'read'} from its drive, with no Archon record yet.`}
            </p>
            <div className="row wrap end">
                {video && book.online && book.files.length > 0 && !watching && <button className="gold" onClick={() => setWatching(true)}>Play</button>}
                {book.online && book.files.map(file => file.format === 'PDF'
                    ? <a key={file.format} className="button" href={link(file.format)} target="_blank" rel="noreferrer">Open</a>
                    : <a key={file.format} className="button" href={link(file.format)} download>Save the {file.format}{video ? ` (${size(file.bytes)})` : ''}</a>)}
                <button onClick={() => g.setLift(null)}>Put down</button>
            </div>
        </div>
    );
}
