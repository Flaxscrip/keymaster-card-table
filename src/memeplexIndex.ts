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
    const response = await fetch(base() + path);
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
const read = (key: string) => JSON.parse(localStorage.getItem(key) || '{}');
const write = (key: string, did: string, value: unknown) => {
    localStorage.setItem(key, JSON.stringify({ ...read(key), [did]: value }));
    window.dispatchEvent(new Event('memeplex-change'));
};
export const follows = (me: string): string[] => read('cardTable.follows')[me] || [];
export const setFollows = (me: string, list: string[]) => write('cardTable.follows', me, [...new Set(list)]);

export interface Pressed { did: string; memeplex: any; registry: string; at: string }
export const pressed = (me: string): Pressed[] => read('cardTable.pressed')[me] || [];
export const setPressed = (me: string, list: Pressed[]) => write('cardTable.pressed', me, list);
