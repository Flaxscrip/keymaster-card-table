// Memeplex: an open publishing graph built on Archon.
//
// Reading comes from the Memeplex indexer every node offers at
// <node>/memeplex/api/v1. Writing needs no service at all: the wallet is in the
// browser, so the table publishes under the author's own key. A publication is
// an asset whose data is { memeplex: { v: 1, kind, author, ... } }, created on
// one of the chain registries Memeplex permits.
import { nodeUrl } from './wallet';

export interface Pub {
    did: string;
    state: 'published' | 'withdrawn';
    memeplex: any;
    versions: { outcome: string; opid: string; type: string; position?: { block?: number; time?: string } }[];
    current: number;
    preview?: { excerpt?: string };
}

// The registries a publication may be anchored on.
export const CHAINS = ['BTC:mainnet', 'ZEC:mainnet', 'ETH:mainnet', 'SOL:mainnet-beta'];

const base = () => `${nodeUrl()}/memeplex/api/v1`;

async function get<T>(path: string): Promise<T> {
    // Always the index's present answer: replies and reactions change under the same address.
    const response = await fetch(base() + path, { cache: 'no-cache' });
    if (!response.ok) throw Object.assign(new Error(`The Memeplex index answered ${response.status}`), { status: response.status });
    return response.json();
}

export const publication = (did: string, versionId?: string) =>
    get<Pub>(`/publications/${encodeURIComponent(did)}${versionId ? `?versionId=${encodeURIComponent(versionId)}` : ''}`);

export const thread = (did: string) => get<{ publication: Pub; depth: number }[]>(`/threads/${encodeURIComponent(did)}`);

export async function timeline(authors: string[], limit = 80): Promise<Pub[]> {
    if (!authors.length) return [];
    const query = authors.slice(0, 60).map(a => `author=${encodeURIComponent(a)}`).join('&');
    return (await get<{ publications: Pub[] }>(`/timeline?${query}&limit=${limit}`)).publications;
}

// Everything published, newest first. Newer indexers list it directly. An older
// one doesn't, so the table finds authors itself: it asks the node which DIDs
// hold Memeplex objects, reads a sample of them, and asks for those authors' timelines.
export async function everyone(): Promise<Pub[]> {
    try {
        return (await get<{ publications: Pub[] }>('/recent?limit=80')).publications;
    } catch (error: any) {
        if (error.status !== 404) throw error;
    }
    const key = `memeplex.authors.${nodeUrl()}`;
    let authors: string[] = JSON.parse(sessionStorage.getItem(key) || '[]');
    if (!authors.length) {
        const response = await fetch(`${nodeUrl()}/api/v1/query`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ where: { '$.*': { $in: ['memeplex'] } } }),
        });
        const dids: string[] = response.ok ? await response.json() : [];
        const step = Math.max(1, Math.floor(dids.length / 160));
        const sample = dids.filter((_, i) => i % step === 0).slice(0, 160);
        const found = new Set<string>();
        for (let i = 0; i < sample.length; i += 16) {
            const batch = await Promise.all(sample.slice(i, i + 16).map(did => publication(did).catch(() => null)));
            for (const pub of batch) if (pub?.memeplex?.author) found.add(pub.memeplex.author);
        }
        authors = [...found];
        sessionStorage.setItem(key, JSON.stringify(authors));
    }
    return timeline(authors);
}

// ---- What others have done with a publication ----
// Replies, boosts (a post that passes it along or quotes it) and tags (a like
// is the tag ❤️). The index counts them; nothing here is kept by the table.
export interface Activity { replies: number; boosts: number; likes: number; liked: string[]; tags: { tag: string; count: number }[] }
export const LIKE = '❤️';

const activity = new Map<string, Activity>();
export const activityOf = (did: string) => activity.get(did);

function read(found: any): Activity {
    const tags: { tag: string; authors?: string[] }[] = found?.tags || [];
    const like = tags.find(t => t.tag === LIKE);
    return {
        replies: Number(found?.replies) || 0,
        boosts: (found?.boosts || []).length,
        likes: like?.authors?.length || 0,
        liked: like?.authors || [],
        tags: tags.filter(t => t.tag !== LIKE).map(t => ({ tag: t.tag, count: t.authors?.length || 0 })),
    };
}

// Newer indexers answer for many publications at once. An older one has no
// such route, so the table asks for each publication's boosts, tags and thread.
const oneByOne = new Set<string>();
export const countsAreSlow = () => oneByOne.has(nodeUrl());

export async function refreshActivity(dids: string[]): Promise<void> {
    const node = nodeUrl();
    const wanted = [...new Set(dids.filter(Boolean))];
    if (!wanted.length) return;
    let changed = false;
    const keep = (did: string, found: any) => {
        const next = read(found);
        if (JSON.stringify(next) !== JSON.stringify(activity.get(did))) { activity.set(did, next); changed = true; }
    };
    if (!oneByOne.has(node)) {
        try {
            for (let i = 0; i < wanted.length; i += 100) {
                const batch = wanted.slice(i, i + 100);
                const found = await get<Record<string, any>>(`/responses?${batch.map(did => `did=${encodeURIComponent(did)}`).join('&')}`);
                if (nodeUrl() !== node) return;
                for (const did of batch) keep(did, found[did]);
            }
        } catch (error: any) {
            if (error.status !== 404) throw error;
            oneByOne.add(node);
        }
    }
    if (oneByOne.has(node)) {
        const each = async (did: string) => {
            const part = <T,>(path: string, none: T) => get<T>(`/${path}/${encodeURIComponent(did)}`).catch(() => none);
            const [boosts, tags, replies] = await Promise.all([part('boosts', [] as any[]), part('tags', [] as any[]), part('threads', [] as any[])]);
            if (nodeUrl() === node) keep(did, { boosts, tags, replies: replies.length });
        };
        for (let i = 0; i < wanted.length; i += 6) await Promise.all(wanted.slice(i, i + 6).map(each));
    }
    if (changed) window.dispatchEvent(new Event('memeplex-activity'));
}

// The body of an article or paper, kept on IPFS and named by its hash.
export async function body(cid: string): Promise<string> {
    const response = await fetch(`${nodeUrl()}/api/v1/ipfs/text/${encodeURIComponent(cid)}?limit=200000`);
    if (!response.ok) throw new Error("This node couldn't provide the text.");
    return response.text();
}

export const headVersion = (pub: Pub) => pub.versions[pub.current]?.opid;
export const anchored = (pub: Pub) => pub.versions[0]?.position;
export const isBoost = (pub: Pub) => pub.memeplex.kind === 'post' && !!pub.memeplex.target && !pub.memeplex.text && !pub.memeplex.title;
export const isArticle = (pub: Pub) => pub.memeplex.kind === 'post' && !!pub.memeplex.title;

// Who the seated identity follows, and what it has published that its chain has
// not anchored yet. Both are kept in this browser only.
const stored = (key: string) => JSON.parse(localStorage.getItem(key) || '{}');
const write = (key: string, did: string, value: unknown) => {
    localStorage.setItem(key, JSON.stringify({ ...stored(key), [did]: value }));
    window.dispatchEvent(new Event('memeplex-change'));
};
export const follows = (me: string): string[] => stored('cardTable.follows')[me] || [];
export const setFollows = (me: string, list: string[]) => write('cardTable.follows', me, [...new Set(list)]);

export interface Pressed { did: string; memeplex: any; registry: string; at: string }
export const pressed = (me: string): Pressed[] => stored('cardTable.pressed')[me] || [];
export const setPressed = (me: string, list: Pressed[]) => write('cardTable.pressed', me, list);
