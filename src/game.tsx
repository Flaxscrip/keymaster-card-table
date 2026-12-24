// Everything on the table, read from Keymaster, plus the few helpers every
// zone needs: run an action, show a note, lift a card, ask before a discard.
import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Keymaster } from './wallet';
import { fetchData, nodeUrl, readAhead, readingOnce, switchNode } from './wallet';
import { timed } from './timing';
import { useBack } from './back';
import { collectWires, loadWires, mailboxOf, takesTips, Wire } from './wires';

export interface IdCard {
    name: string;
    did: string;
    registry: string;
    version: number;
    created: string;
    avatarUrl?: string;
    current: boolean;
    // Set when this node can't resolve the identity: the node it was made on, or 'unknown'.
    away?: string;
    // The relay address this identity receives wires at, once it has put up a mailbox.
    mailbox?: string;
    // Has published a Lightning address, so others can tip this identity.
    tips?: boolean;
}

export interface CredCard {
    did: string;
    vc: any;
    schemaDid: string;
    suit: string;
    revoked: boolean;
    expired: boolean;
    unseen: boolean;
    // Pinned to the holder's identity: 'down' shows only that it is held, 'up' shows its values too.
    pinned?: 'down' | 'up';
}

// A table vote: a Keymaster poll.
export interface Vote {
    did: string;
    name: string;
    question: string;
    options: string[];
    deadline: string;
    owner: string;
    mine: boolean;
    eligible: boolean;
    voted: boolean;
    closed: boolean;
    voters: string[];
    tally?: { vote: number; option: string; count: number }[];
    ballots?: { voter: string; vote: number; option: string }[];
    counts?: { eligible: number; received: number; pending: number };
    final?: boolean;
    posted?: boolean;
}

export interface Contact {
    name: string;
    did: string;
    avatarUrl?: string;
    mailbox?: string;
    tips?: boolean;
}

export interface Bundle {
    name: string;
    did: string;
    members: string[];
}

// A card room: a club with ranks. The room is its Members group, which holds the
// Moderators group, which holds the Admins group, so a higher rank passes every
// lower check. Each of the three carries a `cardRoom` note in its data.
export interface Room {
    did: string;
    name: string;
    mine: boolean;
    owner: string;
    moderators: string;
    admins: string;
}

// A group the seated identity made for a room, to seat people in on its own once the owner places it in a rank.
export interface RoomGroup {
    did: string;
    name: string;
    room: string;
}

export interface Stock {
    name: string;
    did: string;
    schema: any;
    mine: boolean;
}

// A standing permission the seated identity gave an app: a Keymaster grant.
export interface Permit {
    did: string;
    status: 'anchored' | 'pending' | 'unresolved';
    app?: string;
    grant?: { client: string; request?: string; actions?: string[]; expiresAt?: string };
    registry?: string;
}

// A strongbox in the vault zone: a Keymaster vault the wallet knows by alias.
export interface Strongbox {
    did: string;
    name: string;
    mine: boolean;
    owner: string;
    items: { name: string; bytes: number; type: string }[];
    // Everyone with a key besides the owner. Empty for a key holder when the owner hides the list.
    holders: string[];
    secret?: boolean;
    // The seated identity holds no key.
    locked?: boolean;
}

// A letter in the mail slot: a Keymaster Dmail.
export interface Letter {
    did: string;
    subject: string;
    body: string;
    sender: string;
    to: string[];
    date: string;
    tags: string[];
    reference?: string;
    attachments: { name: string; bytes: number; type: string }[];
}

// Something the seated identity owns and keeps in the album: a Keymaster asset.
export interface AssetCard {
    did: string;
    kind: 'picture' | 'document' | 'note' | 'data';
    name: string;
    data: any;
    file?: { cid: string; filename: string; type: string; bytes: number };
    registry: string;
    created: string;
    cloned?: string;
    // Set when the card was left at another node: that node's address.
    away?: string;
}

// Assets that already have a home elsewhere on the table, or are Keymaster's
// own working papers. They stay out of the album.
const PLUMBING = ['schema', 'group', 'challenge', 'response', 'encrypted', 'cipher_hash', 'vault', 'poll', 'ballot', 'notice', 'dmail', 'backup', 'credential'];

// Read a resolved DID document as an album card. Null when it isn't one:
// revoked, not an asset, or one of the plumbing kinds.
export function readAsset(did: string, doc: any, alias?: string): AssetCard | null {
    if (!doc || doc.didDocumentMetadata?.deactivated || doc.didDocumentRegistration?.type !== 'asset') return null;
    const content = doc.didDocumentData || {};
    const keys = Object.keys(content).filter(key => key !== 'cloned');
    if (!keys.length || keys.some(key => PLUMBING.includes(key) || /Grant(Request)?$/.test(key))) return null;
    const file = content.file?.cid ? content.file : undefined;
    const kind = file ? (content.image ? 'picture' : 'document')
        : typeof content.note?.text === 'string' ? 'note' : 'data';
    return {
        did,
        kind,
        name: alias || file?.filename || (kind === 'note' && content.note.title) || keys[0],
        data: content,
        file,
        registry: doc.didDocumentRegistration?.registry || 'unknown',
        created: doc.didDocumentMetadata?.created || '',
        cloned: typeof content.cloned === 'string' ? content.cloned : undefined,
    };
}

export interface TableData {
    ids: IdCard[];
    me?: IdCard;
    hand: CredCard[];
    contacts: Contact[];
    bundles: Bundle[];
    stock: Stock[];
    dealt: CredCard[];
    permits: Permit[];
    assets: AssetCard[];
    letters: Letter[];
    wires: Wire[];
    boxes: Strongbox[];
    votes: Vote[];
    rooms: Room[];
    roomGroups: RoomGroup[];
    // The seated identity's Lightning rack at this node. Null when the node has none to offer.
    chips: { open: boolean; balance: number; tips: boolean } | null;
    registries: string[];
    names: Record<string, string>;
}

// The games the table offers. Add one here and give it a table in Table.tsx.
export const GAMES = [
    { id: 'wallet', name: 'Wallet' },
    { id: 'memeplex', name: 'Memeplex' },
    { id: 'room', name: 'Card Rooms' },
    { id: 'library', name: 'Library' },
] as const;
export type GameId = typeof GAMES[number]['id'];

export type Lift =
    | { kind: 'id'; name: string }
    | { kind: 'cred'; did: string; dealt?: boolean }
    | { kind: 'contact'; name: string }
    | { kind: 'bundle'; did: string }
    | { kind: 'newId' }
    | { kind: 'pickup' }
    | { kind: 'newContact'; did?: string }
    | { kind: 'newStock' }
    | { kind: 'addStock'; did?: string }
    | { kind: 'newBundle'; members: string[] }
    | { kind: 'askSlip' }
    | { kind: 'checkAnswer'; did?: string }
    | { kind: 'handed'; did: string }
    | { kind: 'permit'; did: string }
    | { kind: 'writePermit' }
    | { kind: 'node' }
    | { kind: 'letter'; did: string }
    | { kind: 'wire'; id: string }
    | { kind: 'writeWire'; to?: string }
    | { kind: 'mailbox' }
    | { kind: 'box'; did: string }
    | { kind: 'boxItem'; did: string; name: string }
    | { kind: 'login'; did: string; name?: string }
    | { kind: 'newBox' }
    | { kind: 'safe' }
    | { kind: 'vote'; did: string }
    | { kind: 'callVote' }
    | { kind: 'amend'; did: string }
    | { kind: 'pub'; did: string }
    | { kind: 'writePub'; reply?: string; boost?: string }
    | { kind: 'follow' }
    | { kind: 'openRoom' }
    | { kind: 'joinRoom' }
    | { kind: 'seatIn'; room: string; group?: string; who?: string }
    | { kind: 'deckCard'; room: string; deck: 'role' | 'skill' }
    | { kind: 'roomSeat'; room: string; did: string; rank: string; group?: string }
    | { kind: 'roomGroup'; room: string; did: string; rank?: string }
    | { kind: 'placeGroup'; room: string }
    | { kind: 'roomSetup'; room: string }
    | { kind: 'checkRank'; room: string }
    | { kind: 'libItem'; did: string }
    | { kind: 'book'; id: number }
    | { kind: 'workshop' }
    | { kind: 'rack' }
    | { kind: 'addChips' }
    | { kind: 'payChips' }
    | { kind: 'tip'; to?: string }
    | { kind: 'write'; to?: string[]; reply?: string; draft?: string }
    | { kind: 'folder'; folder: 'inbox' | 'sent' | 'draft' | 'kept' }
    | { kind: 'album'; page?: string }
    | { kind: 'asset'; did: string; page?: string }
    | { kind: 'note'; did?: string; page?: string }
    | { kind: 'raw'; title: string; json: unknown };

interface Game {
    km: Keymaster;
    data: TableData;
    loading: boolean;
    busy: string | null;
    lift: Lift | null;
    setLift: (lift: Lift | null) => void;
    // The album lies open on the felt, over the showdown and the hand, rather than being lifted.
    album: { page?: string } | null;
    closeAlbum: () => void;
    // A strongbox lies open on the felt the same way; its DID, or null.
    box: string | null;
    closeBox: () => void;
    dealer: boolean;
    // Which game is being played on the table. The wallet is one game; others share its seat and cards.
    play: GameId;
    setPlay: (game: GameId) => void;
    committed: string[];
    setCommitted: (dids: string[]) => void;
    setDealer: (on: boolean) => void;
    refresh: () => Promise<void>;
    run: <T>(label: string, action: () => Promise<T>, reload?: boolean) => Promise<T | undefined>;
    note: (text: string, bad?: boolean) => void;
    ask: (question: string, yes: string) => Promise<boolean>;
    nameOf: (did: string) => string;
    markSeen: (did: string) => void;
    copy: (text: string, what: string) => void;
    node: string;
    moveTo: (address: string) => Promise<boolean>;
}

const EMPTY: TableData = { ids: [], hand: [], contacts: [], bundles: [], stock: [], dealt: [], permits: [], assets: [], letters: [], wires: [], boxes: [], votes: [], rooms: [], roomGroups: [], chips: null, registries: [], names: {} };

const GameContext = createContext<Game>(null as any);
export const useGame = () => useContext(GameContext);

const SEEN_KEY = 'cardTable.seenCards';

// Keymaster doesn't record which node a local-registry DID was made on, and a
// local DID resolves nowhere else. The table keeps that here, so that after a
// move it can say where a card was left instead of losing it.
const HOMES_KEY = 'cardTable.homes';
type Home = { node: string; name: string; kind?: AssetCard['kind'] };

function readHomes(): Record<string, Home> {
    try {
        return JSON.parse(localStorage.getItem(HOMES_KEY) || '{}');
    } catch {
        return {};
    }
}

function readSeen(): Set<string> | null {
    const raw = localStorage.getItem(SEEN_KEY);
    return raw ? new Set(JSON.parse(raw)) : null;
}

function errorText(error: any): string {
    return error?.error || error?.message || String(error);
}

const loadTable = (km: Keymaster, avatars: Map<string, string>) => timed('set the table', () => loadTableNow(km, avatars));
const loadTableNow = (km: Keymaster, avatars: Map<string, string>) => readingOnce(async () => {
    // Every DID the wallet knows of, asked for together before Keymaster walks them one by one.
    try {
        const wallet = await km.loadWallet() as any;
        const mine = wallet.ids?.[wallet.current] || {};
        await readAhead([
            ...Object.values(wallet.ids || {}).map((id: any) => id.did),
            ...(mine.owned || []), ...(mine.held || []), ...Object.values(wallet.aliases || wallet.names || {}) as string[],
        ].filter(did => typeof did === 'string'));
    } catch { /* the load below reads whatever this could not */ }
    return setTable(km, avatars);
});

async function setTable(km: Keymaster, avatars: Map<string, string>): Promise<TableData> {
    const docs = new Map<string, Promise<any>>();
    const resolve = (did: string) => {
        if (!docs.has(did)) {
            docs.set(did, km.resolveDID(did).catch(() => null));
        }
        return docs.get(did)!;
    };

    const avatarOf = async (doc: any): Promise<string | undefined> => {
        const avatar = doc?.didDocumentData?.avatar;
        if (typeof avatar !== 'string' || !avatar) return undefined;
        if (avatars.has(avatar)) return avatars.get(avatar);
        try {
            const image = (await resolve(avatar))?.didDocumentData;
            if (!image?.file?.cid || !image?.image) return undefined;
            const bytes = await fetchData(image.file.cid);
            if (!bytes) return undefined;
            const url = `data:${image.file.type};base64,${bytes.toString('base64')}`;
            avatars.set(avatar, url);
            return url;
        } catch {
            return undefined;
        }
    };

    const homes = readHomes();
    const here = nodeUrl();

    const idNames = await km.listIds();
    const currentName = await km.getCurrentId();
    const registries = await km.listRegistries().catch(() => ['hyperswarm']);

    const ids: IdCard[] = await Promise.all(idNames.map(async name => {
        const info = await km.fetchIdInfo(name);
        const doc = await resolve(info.did);
        if (doc?.didDocumentRegistration?.registry === 'local') {
            homes[info.did] = { node: here, name };
        }
        return {
            name,
            did: info.did,
            registry: doc?.didDocumentRegistration?.registry || 'unknown',
            version: Number(doc?.didDocumentMetadata?.versionSequence || doc?.didDocumentMetadata?.version || 1),
            created: doc?.didDocumentMetadata?.created || '',
            avatarUrl: await avatarOf(doc),
            current: name === currentName,
            away: doc ? undefined : homes[info.did]?.node || 'unknown',
            mailbox: mailboxOf(doc),
            tips: takesTips(doc),
        };
    }));
    const me = ids.find(id => id.current);

    // The slow, separate readings (mail is decrypted letter by letter) start
    // now and are collected further down, so they run alongside the rest.
    const soon = <T,>(job: () => Promise<T>, none: T): Promise<T> => me ? job().catch(() => none) : Promise.resolve(none);
    const mailSoon = soon(() => km.listDmail(), {} as Record<string, any>);
    const issuedSoon = soon(() => km.listIssued(), [] as string[]);
    const wiresSoon = soon(() => loadWires(km, me!.did), [] as Awaited<ReturnType<typeof loadWires>>);
    const chipsSoon: Promise<TableData['chips']> = !me ? Promise.resolve(null) : km.getLightningBalance().then(
        ({ balance }) => ({ open: true, balance, tips: !!me.tips }),
        // No rack yet is different from a node that offers none.
        (error: any) => /No Lightning wallet configured/i.test(String(error?.message || error)) ? { open: false, balance: 0, tips: false } : null);

    const names: Record<string, string> = {};
    for (const id of ids) names[id.did] = id.name;

    const boxes: Strongbox[] = [];
    const contacts: Contact[] = [];
    const bundles: Bundle[] = [];
    const stock: Stock[] = [];
    const votes: Vote[] = [];
    const rooms: Room[] = [];
    const roomGroups: RoomGroup[] = [];

    if (me) {
        const aliases = await km.listAliases();
        for (const [alias, did] of Object.entries(aliases)) {
            if (!names[did]) names[did] = alias;
        }

        await Promise.all(Object.entries(aliases).map(async ([alias, did]) => {
            const doc = await resolve(did);
            if (!doc) return;
            const data = doc.didDocumentData || {};
            if (doc.didDocumentRegistration?.type === 'agent') {
                if (!ids.some(id => id.did === did)) {
                    contacts.push({ name: alias, did, avatarUrl: await avatarOf(doc), mailbox: mailboxOf(doc), tips: takesTips(doc) });
                }
            } else if (data.group && data.cardRoom?.moderators) {
                const owner = doc.didDocument?.controller || '';
                rooms.push({ did, name: data.cardRoom.name || alias, mine: owner === me.did, owner, moderators: data.cardRoom.moderators, admins: data.cardRoom.admins });
            } else if (data.schema) {
                stock.push({ name: alias, did, schema: data.schema, mine: false });
            } else if (data.vault) {
                // Letters and polls are vaults too; they have their own places on the table.
                const owner = doc.didDocument?.controller || '';
                const box: Strongbox = { did, name: alias, mine: owner === me.did, owner, items: [], holders: [] };
                try {
                    const items = await km.listVaultItems(did);
                    if (items.poll) {
                        const view = await km.viewPoll(did) as any;
                        const results = view.results;
                        votes.push({
                            did, name: alias, owner, mine: owner === me.did,
                            question: view.description, options: view.options, deadline: view.deadline,
                            eligible: view.isEligible, voted: view.hasVoted, closed: view.voteExpired,
                            voters: owner === me.did ? Object.keys(await km.listPollVoters(did).catch(() => ({}))) : [],
                            tally: results?.tally, ballots: results?.ballots, counts: results?.votes, final: results?.final,
                            posted: !!items.results,
                        });
                        return;
                    }
                    if (items.dmail) return;
                    box.items = Object.entries(items).map(([name, item]: [string, any]) => ({ name, bytes: item.bytes, type: item.type }));
                    box.holders = Object.keys(await km.listVaultMembers(did).catch(() => ({})));
                } catch {
                    box.locked = true;
                }
                boxes.push(box);
            }
        }));

        for (const did of await km.listGroups().catch(() => [] as string[])) {
            const group = await km.getGroup(did).catch(() => null);
            if (!group) continue;
            // A card room's groups belong to the Card Room game, not to the bundles in the Books.
            const room = ((await resolve(did))?.didDocumentData as any)?.cardRoom;
            if (room?.moderators) {
                if (!rooms.some(r => r.did === did)) rooms.push({ did, name: room.name || group.name, mine: true, owner: me.did, moderators: room.moderators, admins: room.admins });
            } else if (room?.groupOf) {
                roomGroups.push({ did, name: group.name, room: room.groupOf });
            } else if (!room) {
                bundles.push({ name: names[did] || group.name, did, members: group.members });
            }
        }

        for (const did of await km.listSchemas().catch(() => [] as string[])) {
            const existing = stock.find(s => s.did === did);
            if (existing) {
                existing.mine = true;
            } else {
                const schema = await km.getSchema(did).catch(() => null) as any;
                if (schema) stock.push({ name: names[did] || schema.title || 'Card', did, schema, mine: true });
            }
        }
    }
    contacts.sort((a, b) => a.name.localeCompare(b.name));
    votes.sort((a, b) => a.deadline.localeCompare(b.deadline));
    boxes.sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
    stock.sort((a, b) => a.name.localeCompare(b.name));

    const seen = readSeen();
    const now = Date.now();

    const toCard = async (did: string): Promise<CredCard | null> => {
        try {
            const vc = await km.getCredential(did) as any;
            if (!vc) return null;
            const schemaDid = vc.credentialSchema?.id || '';
            let suit = names[schemaDid];
            if (!suit && schemaDid) {
                const schema = (await resolve(schemaDid))?.didDocumentData?.schema;
                suit = schema?.title;
            }
            const doc = await resolve(did);
            return {
                did,
                vc,
                schemaDid,
                suit: suit || vc.type?.find((t: string) => t !== 'VerifiableCredential') || 'Credential',
                revoked: !doc || !!doc.didDocumentMetadata?.deactivated,
                expired: !!vc.validUntil && Date.parse(vc.validUntil) < now,
                unseen: !!seen && !seen.has(did),
            };
        } catch {
            return null;
        }
    };

    let hand: CredCard[] = [];
    let dealt: CredCard[] = [];
    if (me) {
        const heldDids = await km.listCredentials();
        hand = (await Promise.all(heldDids.map(toCard))).filter(Boolean) as CredCard[];
        const manifest = (await resolve(me.did))?.didDocumentData?.manifest || {};
        for (const card of hand) {
            const shown = manifest[card.did];
            if (shown) card.pinned = Object.keys(shown.credentialSubject || {}).length > 1 ? 'up' : 'down';
        }
        if (!seen) {
            // First visit: nothing in the hand is news.
            localStorage.setItem(SEEN_KEY, JSON.stringify(heldDids));
        }
        const issuedDids = await issuedSoon;
        dealt = (await Promise.all(issuedDids.map(toCard))).filter(Boolean) as CredCard[];
        dealt.sort((a, b) => (b.vc.validFrom || '').localeCompare(a.vc.validFrom || ''));
    }

    // Keymaster lists any owned DID it can't resolve as a possible grant. Cards
    // known to be left at another node aren't permits.
    const permits: Permit[] = (me ? await km.listGrants().catch(() => [] as Permit[]) : [])
        .filter(permit => !(permit.status === 'unresolved' && homes[permit.did]));

    let assets: AssetCard[] = [];
    if (me) {
        const owned = await km.listAssets().catch(() => [] as string[]);
        assets = (await Promise.all(owned.map(async (did): Promise<AssetCard | null> => {
            const doc = await resolve(did);
            const home = homes[did];
            if (!doc && home?.kind && home.node !== here) {
                return { did, kind: home.kind, name: home.name, data: {}, registry: 'local', created: '', away: home.node };
            }
            const card = readAsset(did, doc, names[did]);
            if (card?.registry === 'local') {
                homes[did] = { node: here, name: card.name, kind: card.kind };
            }
            return card;
        }))).filter(Boolean) as AssetCard[];
        assets.sort((a, b) => b.created.localeCompare(a.created));
    }
    localStorage.setItem(HOMES_KEY, JSON.stringify(homes));

    let letters: Letter[] = [];
    if (me) {
        const mail = await mailSoon;
        letters = Object.entries(mail).map(([did, item]: [string, any]) => ({
            did,
            subject: item.message.subject,
            body: item.message.body,
            sender: item.docs?.didDocument?.controller || '',
            to: [...item.message.to, ...(item.message.cc || [])],
            date: item.date,
            tags: item.tags,
            reference: item.message.reference,
            attachments: Object.entries(item.attachments || {}).map(([name, a]: [string, any]) => ({ name, bytes: a.bytes, type: a.type })),
        }));
        letters.sort((a, b) => b.date.localeCompare(a.date));
    }

    const wires = await wiresSoon;

    const chips = await chipsSoon;

    return { ids, me, hand, contacts, bundles, stock, dealt, permits, assets, letters, wires, boxes, votes, rooms, roomGroups, chips, registries, names };
}

export function GameProvider({ km, children }: { km: Keymaster; children: ReactNode }) {
    const [data, setData] = useState<TableData>(EMPTY);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState<string | null>(null);
    const [lift, liftUp] = useState<Lift | null>(null);
    const [album, setAlbum] = useState<{ page?: string } | null>(null);
    const [openBox, setOpenBox] = useState<string | null>(null);
    // Asking to lift the album opens it on the felt instead; anything else is lifted over it.
    const setLift = useCallback((next: Lift | null) => {
        if (next?.kind === 'album') {
            setAlbum({ page: next.page });
            setOpenBox(null);
            liftUp(null);
        } else if (next?.kind === 'box') {
            setOpenBox(next.did);
            setAlbum(null);
            liftUp(null);
        } else {
            liftUp(next);
        }
    }, []);
    const closeAlbum = useCallback(() => setAlbum(null), []);
    const closeBox = useCallback(() => setOpenBox(null), []);
    const [dealer, setDealer] = useState(false);
    const [play, choosePlay] = useState<GameId>(() => GAMES.some(game => game.id === localStorage.getItem('cardTable.game')) ? localStorage.getItem('cardTable.game') as GameId : 'wallet');
    const setPlay = useCallback((game: GameId) => { localStorage.setItem('cardTable.game', game); choosePlay(game); setAlbum(null); setOpenBox(null); liftUp(null); }, []);
    // The browser's back button walks these: the game, and what is open on it.
    // Going back reopens only slips that are safe to open again from nothing.
    useBack('game', play, (game: GameId) => { if (GAMES.some(known => known.id === game)) { localStorage.setItem('cardTable.game', game); choosePlay(game); } }, '' as GameId);
    useBack('open', { lift, album, box: openBox, dealer }, (was: { lift: Lift | null; album: { page?: string } | null; box: string | null; dealer: boolean }) => {
        liftUp(was.lift && ['book', 'pub', 'workshop'].includes(was.lift.kind) ? was.lift : null);
        setAlbum(was.album);
        setOpenBox(was.box);
        setDealer(was.dealer);
    }, { lift: null, album: null, box: null, dealer: false });
    const [committed, setCommitted] = useState<string[]>([]);
    const [notes, setNotes] = useState<{ id: number; text: string; bad: boolean }[]>([]);
    const [question, setQuestion] = useState<{ text: string; yes: string; answer: (ok: boolean) => void } | null>(null);
    const avatars = useRef(new Map<string, string>());
    const [node, setNode] = useState(nodeUrl());
    const noteId = useRef(0);

    const note = useCallback((text: string, bad = false) => {
        const id = ++noteId.current;
        setNotes(list => [...list, { id, text, bad }]);
        setTimeout(() => setNotes(list => list.filter(n => n.id !== id)), bad ? 7000 : 3500);
    }, []);

    // In development only, the wallet is reachable from the console for testing.
    if (import.meta.env.DEV) (window as any).__km = km;

    const refresh = useCallback(async () => {
        try {
            setData(await loadTable(km, avatars.current));
        } catch (error) {
            note(errorText(error), true);
        } finally {
            setLoading(false);
        }
    }, [km, note]);

    useEffect(() => {
        if (import.meta.env.DEV) (window as any).__refresh = refresh;
        refresh();
    }, [refresh]);

    // The table checks the mail slot when you sit down and once a minute after.
    // Letters and dealt cards both arrive as notices; the table is reset only
    // when the wallet actually gained something.
    const busyRef = useRef(false);
    busyRef.current = !!busy;
    const seatedDid = data.me?.did;
    const mailbox = data.me?.mailbox;
    useEffect(() => {
        if (!seatedDid) return;
        let live = true;
        const check = async () => {
            if (busyRef.current) return;
            try {
                const count = async () => {
                    const id = await km.fetchIdInfo() as any;
                    // A vote sent to this identity arrives as a new named thing on the table.
                    return Object.keys(id.dmail || {}).length + (id.held || []).length + Object.keys(await km.listAliases()).length;
                };
                const before = await count();
                await km.refreshNotices();
                const wired = mailbox ? await collectWires(km, seatedDid, mailbox).catch(() => 0) : 0;
                if (live && (wired || await count() > before)) {
                    await refresh();
                    note('Something came through the mail slot');
                }
            } catch {
                // A missed check is retried on the next tick.
            }
        };
        check();
        const timer = setInterval(check, 60000);
        return () => { live = false; clearInterval(timer); };
    }, [km, seatedDid, mailbox, node, refresh, note]);

    const run = useCallback(async <T,>(label: string, action: () => Promise<T>, reload = true): Promise<T | undefined> => {
        setBusy(label);
        try {
            const result = await action();
            if (reload) await refresh();
            return result;
        } catch (error) {
            note(errorText(error), true);
            return undefined;
        } finally {
            setBusy(null);
        }
    }, [refresh, note]);

    const ask = useCallback((text: string, yes: string) => new Promise<boolean>(answer => {
        setQuestion({ text, yes, answer });
    }), []);

    const nameOf = useCallback((did: string) => data.names[did] || '', [data.names]);

    const markSeen = useCallback((did: string) => {
        const seen = readSeen() || new Set<string>();
        seen.add(did);
        localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
        setData(d => ({ ...d, hand: d.hand.map(c => c.did === did ? { ...c, unseen: false } : c) }));
    }, []);

    const copy = useCallback((text: string, what: string) => {
        navigator.clipboard.writeText(text).then(
            () => note(`${what} copied`),
            () => note(`Couldn't copy the ${what.toLowerCase()}`, true),
        );
    }, [note]);

    const moveTo = useCallback(async (address: string) => {
        const moved = await run('Moving the table…', async () => {
            await switchNode(address);
            // Keymaster remembers the last node's relay address; forget it.
            (km as any)._nodeDidCommEndpoint = undefined;
            return true;
        });
        setNode(nodeUrl());
        return !!moved;
    }, [run, km]);

    const game: Game = { node, moveTo, km, data, loading, busy, lift, setLift, album: data.me ? album : null, closeAlbum, box: data.boxes.some(b => b.did === openBox) ? openBox : null, closeBox, dealer, setDealer, play, setPlay, committed, setCommitted, refresh, run, note, ask, nameOf, markSeen, copy };

    function answer(ok: boolean) {
        question?.answer(ok);
        setQuestion(null);
    }

    return (
        <GameContext.Provider value={game}>
            {children}
            {busy && <div className="busy" role="status"><span className="chip-spin" />{busy}</div>}
            <div className="notes" aria-live="polite">
                {notes.map(n => <div key={n.id} className={n.bad ? 'note bad' : 'note'}>{n.text}</div>)}
            </div>
            {question && (
                <div className="veil top" onClick={() => answer(false)}>
                    <div className="slip ask" onClick={e => e.stopPropagation()} role="alertdialog" aria-label={question.text}>
                        <p>{question.text}</p>
                        <div className="row end">
                            <button onClick={() => answer(false)}>Keep it</button>
                            <button className="danger" onClick={() => answer(true)}>{question.yes}</button>
                        </div>
                    </div>
                </div>
            )}
        </GameContext.Provider>
    );
}
