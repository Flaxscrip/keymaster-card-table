// The Memeplex table: read what authors publish, and publish under your own key.
import { useCallback, useEffect, useState } from 'react';
import { useGame } from './game';
import { IdentityFace } from './cards';
import { Crest, shortDid } from './crest';
import { activityOf, anchored, body, CHAINS, countsAreSlow, everyone, refreshActivity, follows, headVersion, isArticle, isBoost, Pressed, pressed, Pub, publication, setFollows, setPressed, thread, timeline } from './memeplexIndex';

type Deck = 'following' | 'everyone' | 'yours' | { author: string };
type Kind = 'posts' | 'articles' | 'papers';

// A card has no room for pictures or markup: embeds become a word, and the marks are dropped.
const plain = (text = '') => text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => `[${alt || 'picture'}]`).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^#+\s*/gm, '').replace(/[*_`]{1,3}/g, '').trim();

const day = (iso?: string) => iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';

// Authors name themselves in their identity's data. A name is a claim, so the DID is always near it.
const authorNames = new Map<string, string>();
const asked = new Set<string>();
export function useAuthor(did: string): string {
    const g = useGame();
    const [, redraw] = useState(0);
    useEffect(() => {
        const bump = () => redraw(n => n + 1);
        window.addEventListener('memeplex-names', bump);
        if (did && !asked.has(did)) {
            asked.add(did);
            g.km.resolveDID(did).then((doc: any) => {
                const name = String(doc?.didDocumentData?.name || '').replace(/\s+/g, ' ').trim().slice(0, 64);
                if (name) { authorNames.set(did, name); window.dispatchEvent(new Event('memeplex-names')); }
            }).catch(() => undefined);
        }
        return () => window.removeEventListener('memeplex-names', bump);
    }, [did, g.km]);
    return (did === g.data.me?.did ? g.data.me.name : g.nameOf(did) || authorNames.get(did)) || shortDid(did);
}

// What a boost passes along: the post it names, at the version it names.
const targets = new Map<string, Promise<Pub | null>>();
function useTarget(pub: Pub | null): Pub | null | undefined {
    const [target, setTarget] = useState<Pub | null | undefined>(undefined);
    const { target: did, targetVersion } = pub?.memeplex || {};
    useEffect(() => {
        if (!did || pub?.memeplex.kind !== 'post') return;
        const key = `${did}@${targetVersion}`;
        if (!targets.has(key)) targets.set(key, publication(did, targetVersion).catch(() => null));
        let live = true;
        targets.get(key)!.then(found => live && setTarget(found));
        return () => { live = false; };
    }, [did, targetVersion]);
    return target;
}

// Replies, boosts and likes, as the index counts them now.
function useActivity(did: string) {
    const [, redraw] = useState(0);
    useEffect(() => {
        const bump = () => redraw(n => n + 1);
        window.addEventListener('memeplex-activity', bump);
        return () => window.removeEventListener('memeplex-activity', bump);
    }, []);
    return activityOf(did);
}

// Run a job now and then while the page is in view, and again when it comes back into view.
function useEvery(seconds: number, job: () => void) {
    useEffect(() => {
        const run = () => { if (document.visibilityState === 'visible') job(); };
        const timer = setInterval(run, seconds * 1000);
        document.addEventListener('visibilitychange', run);
        return () => { clearInterval(timer); document.removeEventListener('visibilitychange', run); };
    }, [seconds, job]);
}

function Counts({ did, always }: { did: string; always?: boolean }) {
    const a = useActivity(did);
    if (!a || (!always && !a.replies && !a.boosts && !a.likes && !a.tags.length)) return null;
    const some = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const show = (n: number, mark: string, one: string, many: string) => (always || n > 0) && <span title={some(n, one, many)}><i aria-hidden="true">{mark}</i> {n}<span className="sr-only"> {n === 1 ? one : many}</span></span>;
    return (
        <span className="pub-counts">
            {show(a.replies, '✎', 'reply', 'replies')}
            {show(a.boosts, '⇄', 'boost', 'boosts')}
            {show(a.likes, '♥', 'like', 'likes')}
            {a.tags.map(t => <span key={t.tag} title={`Tagged ${t.tag} by ${t.count}`}>{t.tag} {t.count}</span>)}
        </span>
    );
}

function Postmark({ pub }: { pub: Pub }) {
    const position = anchored(pub);
    if (!position?.time) return <span className="postmark waiting">Ink drying</span>;
    return <span className="postmark" title={`Anchored at block ${position.block}`}>{day(position.time)}</span>;
}

// A publication as a card on the spread.
function PubCard({ pub, waiting }: { pub: Pub; waiting?: boolean }) {
    const g = useGame();
    const boost = isBoost(pub);
    const passed = useTarget(pub);
    const shown = boost && passed ? passed : pub;
    const author = useAuthor(shown.memeplex.author);
    const booster = useAuthor(pub.memeplex.author);
    const m = shown.memeplex;
    const letter = (author.match(/[A-Za-z0-9]/)?.[0] || '?').toUpperCase();
    return (
        <button className={`pub-card ${m.kind} ${waiting ? 'waiting' : ''} ${shown.state === 'withdrawn' ? 'withdrawn' : ''}`} onClick={() => !waiting && g.setLift({ kind: 'pub', did: shown.did })} aria-label={`${m.title || m.kind} by ${author}`}>
            <span className="pip top">{letter}</span>
            <span className="pip bottom">{letter}</span>
            {boost && <span className="passed">Passed along by {booster}</span>}
            <span className="byline"><Crest did={m.author} size={22} /> {author}</span>
            {m.title && <strong>{m.title}</strong>}
            <span className="text">{boost && passed === null ? "This node's index doesn't show the post this passes along." : m.title ? (m.subtitle || m.summary || shown.preview?.excerpt || '') : plain(m.text)}</span>
            {!waiting && <Counts did={shown.did} />}
            <span className="foot">
                {waiting ? <span className="postmark waiting">Ink drying</span> : <Postmark pub={shown} />}
                <span>{m.kind === 'paper' ? 'Paper' : m.kind === 'reply' ? 'Reply' : m.title ? 'Article' : m.target ? 'Quote' : 'Post'}</span>
            </span>
        </button>
    );
}

function AuthorCard({ did, on, onClick }: { did: string; on?: boolean; onClick: () => void }) {
    const name = useAuthor(did);
    return (
        <button className={`author-card ${on ? 'on' : ''}`} onClick={onClick} aria-pressed={on}>
            <Crest did={did} size={34} />
            <strong>{name}</strong>
        </button>
    );
}

export default function MemeplexTable() {
    const g = useGame();
    const me = g.data.me;
    const [deck, setDeck] = useState<Deck>('following');
    const [kind, setKind] = useState<Kind>('posts');
    const [pubs, setPubs] = useState<Pub[] | null>(null);
    const [problem, setProblem] = useState('');
    const [tick, setTick] = useState(0);
    const mine = me?.did || '';
    const following = follows(mine);
    const drying = pressed(mine);

    useEffect(() => {
        const bump = () => setTick(n => n + 1);
        window.addEventListener('memeplex-change', bump);
        return () => window.removeEventListener('memeplex-change', bump);
    }, []);

    const deckKey = typeof deck === 'string' ? deck : deck.author;
    const load = useCallback(async (quiet?: boolean) => {
        if (!quiet) setProblem('');
        try {
            const list = deck === 'everyone' ? await everyone()
                : deck === 'yours' ? await timeline(mine ? [mine] : [])
                : deck === 'following' ? await timeline([...(mine ? [mine] : []), ...follows(mine)])
                : await timeline([deck.author]);
            setPubs(list);
            // A boost's card shows the post it passes along, so that is the one to count for.
            refreshActivity(list.map(pub => isBoost(pub) ? pub.memeplex.target : pub.did)).catch(() => undefined);
            // What the index now shows is no longer waiting.
            const still = pressed(mine).filter(p => !list.some(pub => pub.did === p.did));
            if (mine && still.length !== pressed(mine).length && (deck === 'yours' || deck === 'following')) setPressed(mine, still);
        } catch (error: any) {
            if (quiet) return;
            setPubs([]);
            setProblem(error.status === 404 ? "This node doesn't offer a Memeplex index." : String(error.message || error));
        }
    }, [deckKey, mine, g.node]);

    useEffect(() => { setPubs(null); load(); }, [load, tick]);
    // Keep the spread current without clearing it: new posts and new counts just arrive.
    const again = useCallback(() => { load(true); }, [load]);
    useEvery(countsAreSlow() ? 300 : 60, again);

    const shown = (pubs || []).filter(pub =>
        kind === 'papers' ? pub.memeplex.kind === 'paper'
        : kind === 'articles' ? isArticle(pub)
        : pub.memeplex.kind === 'post' && !isArticle(pub) || (typeof deck !== 'string' && pub.memeplex.kind === 'reply'));
    const count = (k: Kind) => (pubs || []).filter(pub => k === 'papers' ? pub.memeplex.kind === 'paper' : k === 'articles' ? isArticle(pub) : pub.memeplex.kind === 'post' && !isArticle(pub)).length;
    const waiting: Pub[] = kind === 'posts' && (deck === 'following' || deck === 'yours')
        ? drying.filter(p => p.memeplex.kind !== 'reply').map(p => ({ did: p.did, state: 'published', memeplex: p.memeplex, versions: [], current: 0 }))
        : [];
    const title = deck === 'following' ? 'Following' : deck === 'everyone' ? 'Everyone' : deck === 'yours' ? 'Yours' : 'One author';

    return (
        <div className="grid memeplex-grid">
            <section className="zone" style={{ gridArea: 'authors' }} aria-label="Authors">
                <header><h2>Authors</h2><span>Who you follow</span></header>
                <div className="zone-body">
                    <div className="stack-list author-shelf">
                        {following.map(did => <AuthorCard key={did} did={did} on={typeof deck !== 'string' && deck.author === did} onClick={() => setDeck({ author: did })} />)}
                        {me && <button className="ghost" onClick={() => g.setLift({ kind: 'follow' })}>Follow someone</button>}
                    </div>
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'decks' }} aria-label="Decks">
                <header><h2>Decks</h2><span>What to lay out</span></header>
                <div className="zone-body deck-list">
                    {(['following', 'everyone', 'yours'] as const).map(d => (
                        <button key={d} className={deck === d ? 'gold' : ''} onClick={() => setDeck(d)}>{d === 'following' ? 'Following' : d === 'everyone' ? 'Everyone' : 'Yours'}</button>
                    ))}
                    <hr />
                    {(['posts', 'articles', 'papers'] as const).map(k => (
                        <button key={k} className={`ghost ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>{k[0].toUpperCase() + k.slice(1)} {pubs ? count(k) || '' : ''}</button>
                    ))}
                </div>
            </section>

            <section className="zone spread" style={{ gridArea: 'spread' }} aria-label="The spread">
                <header>
                    <h2>The spread</h2>
                    <span>{title} · newest first</span>
                    {typeof deck !== 'string' && <AuthorBar did={deck.author} />}
                    <button className="felt-link" onClick={() => setTick(n => n + 1)}>Deal again</button>
                </header>
                <div className="zone-body">
                    {!pubs && <p className="soon">Dealing…</p>}
                    {problem && <p className="soon">{problem}</p>}
                    {pubs && !problem && !shown.length && !waiting.length && (
                        <p className="soon">{deck === 'following' && !following.length ? 'Nothing here yet. Follow an author, or look through Everyone.' : `No ${kind} in this deck.`}</p>
                    )}
                    <div className="pub-spread">
                        {waiting.map(pub => <PubCard key={pub.did} pub={pub} waiting />)}
                        {shown.map(pub => <PubCard key={pub.did} pub={pub} />)}
                    </div>
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'desk' }} aria-label="Writing desk">
                <header><h2>Writing desk</h2><span>Publish under your own key</span></header>
                <div className="zone-body deck-list">
                    {me ? <button className="gold" onClick={() => g.setLift({ kind: 'writePub' })}>Write a post</button> : <p className="soon">No one is seated</p>}
                    {drying.length > 0 && <span className="felt-note small">{drying.length} waiting on {drying.length === 1 ? 'its' : 'their'} chain</span>}
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'seat' }} aria-label="Your seat">
                <header><h2>Your seat</h2></header>
                <div className="zone-body seat-body">
                    {me ? <div className="card small seated" role="button" tabIndex={0} onClick={() => setDeck('yours')} aria-label={`${me.name}. Show your own publications`}><IdentityFace id={me} /></div> : <p className="soon">Empty chair. Draw an identity at the Wallet table to publish.</p>}
                </div>
            </section>
        </div>
    );
}

function AuthorBar({ did }: { did: string }) {
    const g = useGame();
    const mine = g.data.me?.did || '';
    const name = useAuthor(did);
    const followed = follows(mine).includes(did);
    if (!mine || did === mine) return <span>{name}</span>;
    return (
        <button className="felt-link" onClick={() => setFollows(mine, followed ? follows(mine).filter(d => d !== did) : [...follows(mine), did])}>
            {followed ? `Unfollow ${name}` : `Follow ${name}`}
        </button>
    );
}

// Follow an author: one of your calling cards, or anyone by DID.
export function FollowSlip() {
    const g = useGame();
    const mine = g.data.me!.did;
    const [did, setDid] = useState('');
    const known = g.data.contacts.filter(c => !follows(mine).includes(c.did));
    const follow = (who: string) => { setFollows(mine, [...follows(mine), who]); g.setLift(null); };
    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); if (did.trim().startsWith('did:')) follow(did.trim()); }}>
            <h2>Follow someone</h2>
            <p>Your follows are kept in this browser and published nowhere. The node you read from does see whose posts you ask for.</p>
            {known.length > 0 && <div className="row wrap">{known.map(c => <button type="button" key={c.did} onClick={() => follow(c.did)}>{c.name}</button>)}</div>}
            <label>Or paste an author's DID
                <input value={did} onChange={e => setDid(e.target.value)} placeholder="did:cid:…" spellCheck={false} />
            </label>
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={!did.trim().startsWith('did:')}>Follow</button>
            </div>
        </form>
    );
}

// A publication lifted off the spread: all of it, its replies, and its signed history on the back.
export function PubSlip({ did }: { did: string }) {
    const g = useGame();
    const { km } = g;
    const mine = g.data.me?.did || '';
    const [pub, setPub] = useState<Pub | null>(null);
    const [replies, setReplies] = useState<{ publication: Pub; depth: number }[]>([]);
    const [text, setText] = useState<string | null>(null);
    const [back, setBack] = useState(false);
    const [problem, setProblem] = useState('');
    const author = useAuthor(pub?.memeplex.author || '');
    const quoted = useTarget(pub);
    const quotedAuthor = useAuthor(quoted?.memeplex.author || '');

    useEffect(() => {
        let live = true;
        publication(did).then(found => {
            if (!live) return;
            setPub(found);
            const cid = found.memeplex.content?.cid;
            if (cid) body(cid).then(t => live && setText(t), () => live && setText(''));
        }, error => live && setProblem(error.status === 404 ? "The index doesn't show this as a publication. It may not be anchored yet." : String(error.message || error)));
        return () => { live = false; };
    }, [did]);

    // Its replies and counts, read again while it is held up.
    const [checking, setChecking] = useState(false);
    const check = useCallback(async () => {
        setChecking(true);
        await Promise.all([
            thread(did).then(setReplies, () => undefined),
            refreshActivity([did]).catch(() => undefined),
            publication(did).then(found => setPub(was => was && JSON.stringify(was) === JSON.stringify(found) ? was : found), () => undefined),
        ]);
        setChecking(false);
    }, [did]);
    useEffect(() => { setReplies([]); check(); }, [check]);
    useEvery(30, check);

    if (problem) return <div className="slip press-slip"><p className="problem">{problem}</p><div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div></div>;
    if (!pub) return <div className="slip press-slip"><p className="hint">Picking it up…</p></div>;
    const m = pub.memeplex;
    const own = m.author === mine && !m.grant;
    const followed = follows(mine).includes(m.author);

    async function withdraw() {
        if (!(await g.ask('Withdraw this? It stops being shown as published. Its earlier versions stay in the public history and can still be read by anyone.', 'Withdraw'))) return;
        const ok = await g.run('Withdrawing…', () => km.revokeDID(did), false);
        if (ok) { g.note('Withdrawn. The index shows it once the chain records it.'); g.setLift(null); }
    }

    return (
        <div className="slip wide press-slip">
            <div className="row">
                <span className="byline"><Crest did={m.author} size={28} /> <strong>{author}</strong></span>
                <span className="hint" title={m.author}>{shortDid(m.author)}</span>
                {mine && m.author !== mine && <button onClick={() => setFollows(mine, followed ? follows(mine).filter(d => d !== m.author) : [...follows(mine), m.author])}>{followed ? 'Unfollow' : 'Follow'}</button>}
            </div>
            {pub.state === 'withdrawn' && <p className="problem">The author has withdrawn this.</p>}
            {!back && (
                <>
                    {m.title && <h2>{m.title}</h2>}
                    {m.subtitle && <p>{m.subtitle}</p>}
                    <div className="pub-text">{m.content ? (text === null ? 'Fetching the text…' : text || "This node couldn't provide the text.") : m.text}</div>
                    {m.kind === 'post' && m.target && (quoted
                        ? <button className="quoted" onClick={() => g.setLift({ kind: 'pub', did: quoted.did })}><strong>{quotedAuthor}</strong> {quoted.memeplex.title || plain(quoted.memeplex.text)}</button>
                        : quoted === null && <p className="hint">It quotes a post this node's index doesn't show as published.</p>)}
                    <div className="row wrap"><Counts did={did} always /><button className="link" onClick={check} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button></div>
                    <div className="row"><Postmark pub={pub} /><span className="hint">{m.grant ? 'Published by an app under a grant from the author' : "Signed with the author's own key"}</span></div>
                    {replies.length > 0 && (
                        <ul className="thread">
                            {replies.map(({ publication: reply, depth }) => <Reply key={reply.did} pub={reply} depth={depth} />)}
                        </ul>
                    )}
                </>
            )}
            {back && (
                <dl className="facts">
                    <dt>DID</dt><dd><code>{pub.did}</code></dd>
                    {pub.versions.map((version, i) => (
                        <div key={version.opid} style={{ display: 'contents' }}>
                            <dt>{version.type}{i === pub.current ? ' (shown)' : ''}</dt>
                            <dd>{version.position?.time ? `${new Date(version.position.time).toLocaleString()} · block ${version.position.block}` : 'Not anchored yet'} · {version.outcome}</dd>
                        </div>
                    ))}
                </dl>
            )}
            <div className="row wrap">
                {mine && pub.state === 'published' && <button className="gold" onClick={() => g.setLift({ kind: 'writePub', reply: did })}>Reply</button>}
                {mine && pub.state === 'published' && m.kind !== 'reply' && <button onClick={() => g.setLift({ kind: 'writePub', boost: did })}>Pass along</button>}
                <button onClick={() => setBack(b => !b)}>{back ? 'Turn back' : 'Turn over'}</button>
                <button onClick={() => g.copy(pub.did, 'Publication DID')}>Copy DID</button>
                {own && pub.state === 'published' && <button className="danger" onClick={withdraw}>Withdraw</button>}
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

function Reply({ pub, depth }: { pub: Pub; depth: number }) {
    const g = useGame();
    const author = useAuthor(pub.memeplex.author);
    return (
        <li style={{ marginLeft: Math.min(depth, 5) * 16 }}>
            <button className="reply" onClick={() => g.setLift({ kind: 'pub', did: pub.did })}>
                <span className="byline"><Crest did={pub.memeplex.author} size={18} /> <strong>{author}</strong> <span className="hint">{day(anchored(pub)?.time)}</span></span>
                <span>{pub.state === 'withdrawn' ? 'Withdrawn by its author' : plain(pub.memeplex.text)}</span>
            </button>
        </li>
    );
}

// Write a post or a reply, or pass a post along, and publish it under your own key.
export function WritePubSlip({ reply, boost }: { reply?: string; boost?: string }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const chains = CHAINS.filter(chain => data.registries.includes(chain));
    const [chain, setChain] = useState(chains[0] || '');
    const [text, setText] = useState('');
    const [target, setTarget] = useState<Pub | null>(null);
    const [problem, setProblem] = useState('');
    const about = reply || boost;
    const targetAuthor = useAuthor(target?.memeplex.author || '');

    useEffect(() => {
        if (about) publication(about).then(setTarget, () => setProblem("The post this answers can't be read from the index."));
    }, [about]);

    async function publish() {
        if (!boost && !text.trim()) return setProblem('Write something first.');
        if (about && !target) return;
        const what = boost ? 'Pass this post along' : reply ? 'Publish this reply' : 'Publish this post';
        if (!(await g.ask(`${what} as ${me.name} on ${chain}? It is public and signed by your key. You can withdraw it later, but it stays in the public history for good.`, 'Publish'))) return;
        const memeplex: any = { v: 1, kind: reply ? 'reply' : 'post', author: me.did };
        if (about) { memeplex.target = target!.did; memeplex.targetVersion = headVersion(target!); }
        if (!boost) memeplex.text = text.trim();
        const did = await g.run('Going to press…', () => km.createAsset({ memeplex }, { registry: chain }), false);
        if (did) {
            const waiting: Pressed = { did, memeplex, registry: chain, at: new Date().toISOString() };
            setPressed(me.did, [waiting, ...JSON.parse(localStorage.getItem('cardTable.pressed') || '{}')[me.did] || []]);
            g.note(`Signed and sent. It's a publication once ${chain} anchors it, which can take minutes to an hour.`);
            g.setLift(null);
        }
    }

    return (
        <form className="slip wide press-slip" onSubmit={e => { e.preventDefault(); publish(); }}>
            <h2>{boost ? 'Pass along' : reply ? 'Reply' : 'Write a post'}</h2>
            {target && <blockquote className="quoted"><strong>{targetAuthor}</strong> {target.memeplex.title || target.memeplex.text}</blockquote>}
            {!boost && (
                <label>{reply ? 'Your reply' : 'Your post'}
                    <textarea rows={6} value={text} onChange={e => { setText(e.target.value); setProblem(''); }} placeholder="Markdown is allowed" autoFocus />
                </label>
            )}
            {chains.length > 1 && (
                <label>Chain
                    <select value={chain} onChange={e => setChain(e.target.value)}>{chains.map(c => <option key={c}>{c}</option>)}</select>
                </label>
            )}
            {!chains.length && <p className="problem">This node offers none of the chains Memeplex publishes on ({CHAINS.join(', ')}). Move the table to a node that does.</p>}
            <span className="hint">Published as {me.name}, signed with your own key. No app or grant is involved.</span>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={!chains.length || (!!about && !target)}>Publish</button>
            </div>
        </form>
    );
}
