// The Card Room: a club roster with ranks, kept in the members' own wallets.
//
// A room is three Archon groups its owner holds: Members, which contains
// Moderators, which contains Admins. Rank is checked with testGroup, which
// follows nesting, so a higher rank passes every lower check. The owner
// delegates by placing another member's own group in a rank: that member then
// seats and removes people in their group without the owner, and the owner
// revokes all of them by taking the one group out.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { hold, holding, touch } from './hold';
import { useGame, Room } from './game';
import { IdentityFace } from './cards';
import { Crest, shortDid } from './crest';
import { useAuthor } from './MemeplexTable';

export type Rank = 'admins' | 'moderators' | 'members';
export const RANKS: { id: Rank; name: string; one: string; hint: string }[] = [
    { id: 'admins', name: 'Admins', one: 'Admin', hint: 'Help run the room' },
    { id: 'moderators', name: 'Moderators', one: 'Moderator', hint: 'Keep order' },
    { id: 'members', name: 'Members', one: 'Member', hint: 'Everyone in the room' },
];
const rankName = (rank: string) => rank === 'owner' ? 'Owner' : RANKS.find(r => r.id === rank)?.one || 'Not in the room';
const rankDid = (room: Room, rank: Rank) => rank === 'members' ? room.did : room[rank];

interface Seat {
    did: string;
    // A person, or a group a member runs: its owner and the people it seats.
    group?: { name: string; owner: string; members: string[] };
}
type Roster = Record<Rank, Seat[]>;

// What the room records about one member. It lives in the data of the group the
// member is seated through, so whoever seats them is the one who can write it:
// the owner for people seated in a rank, a member for the people in their own group.
export interface MemberRecord {
    roles?: string[];
    skills?: Record<string, number>;
    notes?: { at: string; text: string }[];
    // The credential dealt for each role and skill, by `role:Name` or `skill:Name`.
    creds?: Record<string, string>;
}
type Records = Record<string, MemberRecord>;
interface Setup { roles: string[]; skills: string[] }

// Change the card-room note on a group without touching the rest of its data.
async function patchRoomData(km: any, did: string, change: (cardRoom: any) => any) {
    const doc = await km.resolveDID(did);
    return km.mergeData(did, { cardRoom: change({ ...(doc.didDocumentData?.cardRoom || {}) }) });
}

async function loadRoster(km: any, room: Room): Promise<{ roster: Roster; records: Records; setup: Setup }> {
    const roster: Roster = { admins: [], moderators: [], members: [] };
    const home = ((await km.resolveDID(room.did)) as any).didDocumentData?.cardRoom || {};
    const records: Records = { ...(home.people || {}) };
    await Promise.all(RANKS.map(async ({ id }) => {
        const group = await km.getGroup(rankDid(room, id));
        const inside = (group?.members || []).filter((did: string) => did !== room.admins && did !== room.moderators && did !== room.owner);
        roster[id] = await Promise.all(inside.map(async (did: string): Promise<Seat> => {
            const doc = await km.resolveDID(did).catch(() => null);
            const data = doc?.didDocumentData as any;
            if (!data?.group) return { did };
            Object.assign(records, data.cardRoom?.people || {});
            return { did, group: { name: data.name || 'Group', owner: doc.didDocument?.controller || '', members: data.group.members || [] } };
        }));
    }));
    return { roster, records, setup: { roles: home.roles || [], skills: home.skills || [] } };
}

// The history log is not kept anywhere: it is read from the signed versions of
// the room's groups. Each change to a group is a version its owner signed, so
// the log lists what changed between one version and the next.
export interface LogEntry { at: string; text: string; by: string }
const pastVersions = new Map<string, any>();
async function versionsOf(km: any, did: string): Promise<any[]> {
    const head = await km.resolveDID(did);
    const count = Number(head.didDocumentMetadata?.versionSequence || 1);
    return Promise.all(Array.from({ length: count }, (_, i) => {
        const key = `${did}#${i + 1}`;
        if (!pastVersions.has(key)) pastVersions.set(key, km.resolveDID(did, { versionSequence: i + 1 }).catch(() => null));
        return pastVersions.get(key);
    }));
}

async function historyOf(km: any, room: Room, member: string): Promise<LogEntry[]> {
    const sources: { did: string; seated: string; left: string }[] = [
        ...RANKS.map(rank => ({ did: rankDid(room, rank.id), seated: `Seated as ${rank.one.toLowerCase()}`, left: `No longer seated with the ${rank.name.toLowerCase()}` })),
    ];
    for (const rank of RANKS) {
        const group = await km.getGroup(rankDid(room, rank.id)).catch(() => null);
        for (const did of group?.members || []) {
            const data = ((await km.resolveDID(did).catch(() => null)) as any)?.didDocumentData;
            if (data?.group && did !== room.admins && did !== room.moderators) sources.push({ did, seated: `Seated in ${data.name || 'a group'}`, left: `Removed from ${data.name || 'a group'}` });
        }
    }
    const log: LogEntry[] = [];
    await Promise.all(sources.map(async source => {
        const versions = (await versionsOf(km, source.did)).filter(Boolean);
        let was = false;
        let before: MemberRecord = {};
        for (const doc of versions) {
            const data = doc.didDocumentData || {};
            const at = doc.didDocumentMetadata?.updated || doc.didDocumentMetadata?.created || '';
            const by = doc.didDocument?.controller || '';
            const add = (text: string) => log.push({ at, text, by });
            const is = !!data.group?.members?.includes(member);
            if (is && !was) add(source.seated);
            if (!is && was) add(source.left);
            was = is;
            const now: MemberRecord = data.cardRoom?.people?.[member] || {};
            for (const role of now.roles || []) if (!before.roles?.includes(role)) add(`Given the role ${role}`);
            for (const role of before.roles || []) if (!now.roles?.includes(role)) add(`Role ${role} taken away`);
            for (const [skill, level] of Object.entries(now.skills || {})) if (before.skills?.[skill] !== level) add(`${skill} set to ${level}`);
            for (const skill of Object.keys(before.skills || {})) if (!(skill in (now.skills || {}))) add(`${skill} removed`);
            for (const note of (now.notes || []).slice((before.notes || []).length)) add(`Note: ${note.text}`);
            before = now;
        }
    }));
    return log.sort((a, b) => b.at.localeCompare(a.at));
}

// The highest rank someone holds, reading the roster as laid out.
function rankIn(room: Room, roster: Roster | null, did: string): string {
    if (did === room.owner) return 'owner';
    if (!roster) return '';
    return RANKS.find(({ id }) => roster[id].some(seat => seat.did === did || seat.group?.members.includes(did)))?.id || '';
}

// ---- Role and skill cards are credentials ----
// Giving a role or a skill does two things: it writes it on the public roster,
// and it deals the member a credential they hold in their own wallet. Taking a
// role away revokes that credential; changing a skill's level amends it.
export type Deck = 'role' | 'skill';
const credKey = (deck: Deck, name: string) => `${deck}:${name}`;

const cardSchema = (title: string, properties: Record<string, { type: string }>) => ({
    $schema: 'http://json-schema.org/draft-07/schema#',
    title,
    type: 'object',
    properties,
    required: Object.keys(properties),
});

// The room's two card stocks. The owner prints them once; everyone who deals for the room reuses them.
async function roomSchemas(km: any, room: Room): Promise<{ role: string; skill: string }> {
    const cardRoom = ((await km.resolveDID(room.did)) as any).didDocumentData?.cardRoom || {};
    if (cardRoom.roleSchema && cardRoom.skillSchema) return { role: cardRoom.roleSchema, skill: cardRoom.skillSchema };
    if (!room.mine) throw new Error("The owner hasn't printed role or skill cards for this room yet.");
    const role = await km.createSchema(cardSchema(`${room.name} role`, { room: { type: 'string' }, roomName: { type: 'string' }, role: { type: 'string' } }));
    const skill = await km.createSchema(cardSchema(`${room.name} skill`, { room: { type: 'string' }, roomName: { type: 'string' }, skill: { type: 'string' }, level: { type: 'integer' } }));
    await patchRoomData(km, room.did, c => ({ ...c, roleSchema: role, skillSchema: skill }));
    return { role, skill };
}

async function addToDeck(km: any, room: Room, deck: Deck, name: string) {
    await roomSchemas(km, room);
    const list = deck === 'role' ? 'roles' : 'skills';
    await patchRoomData(km, room.did, c => ({ ...c, [list]: [...new Set([...(c[list] || []), name])] }));
}

const patchPerson = (km: any, home: string, did: string, change: (record: MemberRecord) => MemberRecord) =>
    patchRoomData(km, home, c => ({ ...c, people: { ...(c.people || {}), [did]: change({ ...(c.people?.[did] || {}) }) } }));

async function giveCard(km: any, me: string, room: Room, home: string, did: string, deck: Deck, name: string, level = 1) {
    const schemas = await roomSchemas(km, room);
    const claims = deck === 'role'
        ? { room: room.did, roomName: room.name, role: name }
        : { room: room.did, roomName: room.name, skill: name, level };
    const bound = await km.bindCredential(did, { schema: schemas[deck], claims });
    const cred = await km.issueCredential(bound);
    // The holder picks it up at their own table; a card dealt to yourself goes straight to your hand.
    if (did === me) await km.acceptCredential(cred);
    else await km.sendCredential(cred).catch(() => null);
    await patchPerson(km, home, did, r => ({
        ...r,
        roles: deck === 'role' ? [...new Set([...(r.roles || []), name])] : r.roles,
        skills: deck === 'skill' ? { ...(r.skills || {}), [name]: level } : r.skills,
        creds: { ...(r.creds || {}), [credKey(deck, name)]: cred },
    }));
}

async function takeCard(km: any, home: string, did: string, deck: Deck, name: string) {
    const doc = await km.resolveDID(home) as any;
    const cred = doc.didDocumentData?.cardRoom?.people?.[did]?.creds?.[credKey(deck, name)];
    if (cred) await km.revokeCredential(cred).catch(() => null);
    await patchPerson(km, home, did, r => {
        const creds = { ...(r.creds || {}) };
        delete creds[credKey(deck, name)];
        const skills = { ...(r.skills || {}) };
        if (deck === 'skill') delete skills[name];
        return { ...r, roles: deck === 'role' ? (r.roles || []).filter(x => x !== name) : r.roles, skills, creds };
    });
}

async function setLevel(km: any, me: string, room: Room, home: string, did: string, name: string, level: number) {
    const doc = await km.resolveDID(home) as any;
    const cred = doc.didDocumentData?.cardRoom?.people?.[did]?.creds?.[credKey('skill', name)];
    if (!level) return takeCard(km, home, did, 'skill', name);
    if (!cred) return giveCard(km, me, room, home, did, 'skill', name, level);
    const vc = await km.getCredential(cred) as any;
    await km.updateCredential(cred, { ...vc, credentialSubject: { ...vc.credentialSubject, level } });
    await patchPerson(km, home, did, r => ({ ...r, skills: { ...(r.skills || {}), [name]: level } }));
}

// ---- Work in the background ----
// A change to a room is a signed write to the node, and some take several of
// them. None of that should hold the table: the card is laid face down where it
// is going, the writes run one after another behind it, and it turns face up
// when they are done. Writes to one group must not overlap (each reads the
// group's data and writes it back), so they share one queue.
interface Job {
    id: number;
    kind: 'seat' | 'leave' | 'deck' | 'give' | 'take';
    did?: string;
    to?: string;
    deck?: Deck;
    name?: string;
}
let jobs: Job[] = [];
let lastJob = 0;
let queue: Promise<unknown> = Promise.resolve();
let relay: () => Promise<void> = async () => undefined;
const watchers = new Set<() => void>();
const tell = () => watchers.forEach(watch => watch());
const useJobs = () => useSyncExternalStore(watch => { watchers.add(watch); return () => { watchers.delete(watch); }; }, () => jobs);

function background(job: Omit<Job, 'id'>, action: () => Promise<unknown>, note: (text: string, bad?: boolean) => void, done?: (failed: boolean) => void) {
    const entry: Job = { ...job, id: ++lastJob };
    jobs = [...jobs, entry];
    tell();
    queue = queue.then(async () => {
        let failed = false;
        try {
            await action();
        } catch (error: any) {
            failed = true;
            note(String(error?.message || error?.type || error), true);
        }
        // Read the roster again before the face-down card is taken away, so the real one is there to replace it.
        await relay().catch(() => undefined);
        jobs = jobs.filter(j => j !== entry);
        tell();
        done?.(failed);
    });
}

// A card on its way: laid face down until the node has it.
function FaceDown({ label, small }: { label: string; small?: boolean }) {
    return small
        ? <i className="mini pending" title={label} aria-label={label} />
        : <div className="tile facedown" role="status" aria-label={label}><span>◆</span></div>;
}

// ---- Dragging on the felt ----
// Drop targets sit inside one another (a member in a group in a level), so a
// target that takes a card keeps it from the ones around it.
export function drop(accepts: string[] | false, take: (type: string, value: string) => void) {
    if (!accepts) return {};
    const match = (e: React.DragEvent) => accepts.find(type => e.dataTransfer.types.includes(`card/${type}`));
    return {
        // A card picked up with a tap (see hold.ts) is put down with a tap on any of these.
        'data-accepts': accepts.join(' '),
        onClickCapture: (e: React.MouseEvent) => {
            const held = holding();
            if (!held || !accepts.includes(held.type)) return;
            // The innermost place that takes the card gets it.
            const inner = (e.target as HTMLElement).closest(`[data-accepts~="${held.type}"]`);
            if (inner !== e.currentTarget) return;
            e.stopPropagation();
            e.preventDefault();
            hold(null);
            take(held.type, held.value);
        },
        onDragOver: (e: React.DragEvent) => { if (match(e)) { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.add('drop-ready'); } },
        onDragLeave: (e: React.DragEvent) => e.currentTarget.classList.remove('drop-ready'),
        onDrop: (e: React.DragEvent) => {
            e.currentTarget.classList.remove('drop-ready');
            const type = match(e);
            if (type) { e.preventDefault(); e.stopPropagation(); take(type, e.dataTransfer.getData(`card/${type}`)); }
        },
    };
}

// A card on the felt: tap it, drag it, or drop something on it.
export function Tile({ className, label, onClick, drag, accepts, onTake, tapOpens, children }: {
    className: string; label: string; onClick?: () => void; drag?: { type: string; value: string; zone?: string };
    accepts?: string[] | false; onTake?: (type: string, value: string) => void; children: React.ReactNode;
    // A card whose first use is to be looked at: a tap opens it, and it is picked up from there.
    tapOpens?: boolean;
}) {
    return (
        <div
            className={`tile ${className} ${drag ? 'draggable' : ''}`}
            role={onClick || drag ? 'button' : undefined}
            tabIndex={onClick || drag ? 0 : undefined}
            aria-label={label}
            onClick={() => {
                // On a touch screen a tap picks a movable card up; the holding bar can still open it.
                if (touch && drag && !(tapOpens && onClick)) {
                    const held = holding();
                    hold(held?.type === drag.type && held.value === drag.value ? null : { type: drag.type, value: drag.value, zone: drag.zone, label, open: onClick });
                } else onClick?.();
            }}
            onKeyDown={e => { if (onClick && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick(); } }}
            draggable={!!drag}
            onDragStart={drag ? e => { e.stopPropagation(); e.dataTransfer.setData(`card/${drag.type}`, drag.value); e.dataTransfer.effectAllowed = 'move'; } : undefined}
            {...drop(accepts || false, onTake || (() => undefined))}
        >
            {children}
        </div>
    );
}

function PersonTile({ did, note, record, leaving, pending = [], ...rest }: { did: string; note?: string; record?: MemberRecord; leaving?: boolean; pending?: Job[]; onClick?: () => void; drag?: { type: string; value: string }; accepts?: string[] | false; onTake?: (type: string, value: string) => void }) {
    const name = useAuthor(did);
    const roles = record?.roles || [];
    const skills = Object.entries(record?.skills || {});
    return (
        <Tile className={`author-card room-seat ${leaving ? 'leaving' : ''}`} label={name} {...rest}>
            <Crest did={did} size={30} />
            <strong>{name}</strong>
            {note && <small>{note}</small>}
            {(roles.length > 0 || skills.length > 0 || pending.length > 0) && (
                <span className="held">
                    {roles.map(role => <i key={role} className="mini role" title={`Role: ${role}`}>{role[0]}</i>)}
                    {skills.map(([skill, level]) => <i key={skill} className="mini skill" title={`${skill}: ${level} of 5`}>{level}</i>)}
                    {pending.filter(job => job.deck === 'role' ? !roles.includes(job.name!) : !record?.skills?.[job.name!]).map(job => <FaceDown key={job.id} small label={`Dealing ${job.name}`} />)}
                </span>
            )}
        </Tile>
    );
}

export default function CardRoomTable() {
    const g = useGame();
    const { data, km } = g;
    const me = data.me;
    const [chosen, setChosen] = useState(() => localStorage.getItem('cardTable.room') || '');
    const room = data.rooms.find(r => r.did === chosen) || data.rooms[0];
    const [roster, setRoster] = useState<Roster | null>(null);
    const [records, setRecords] = useState<Records>({});
    const [setup, setSetup] = useState<Setup>({ roles: [], skills: [] });
    const [problem, setProblem] = useState('');

    const load = useCallback(() => {
        setProblem('');
        if (!room) return setRoster(null);
        loadRoster(km, room).then(found => { setRoster(found.roster); setRecords(found.records); setSetup(found.setup); }, error => { setRoster(null); setProblem(String(error.message || error)); });
    }, [km, room?.did, data]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => { setRoster(null); }, [room?.did]);
    const pending = useJobs();
    // Background work reads the roster again through this when it finishes.
    useEffect(() => {
        relay = async () => {
            if (!room) return;
            const found = await loadRoster(km, room);
            setRoster(found.roster); setRecords(found.records); setSetup(found.setup);
        };
        return () => { relay = async () => undefined; };
    }, [km, room?.did]);
    const moving = (did: string) => pending.some(job => (job.kind === 'seat' || job.kind === 'leave') && job.did === did);
    const arriving = (to: string) => pending.filter(job => job.kind === 'seat' && job.to === to);

    const pick = (did: string) => { localStorage.setItem('cardTable.room', did); setChosen(did); };
    const mine = me?.did || '';
    const myRank = room ? rankIn(room, roster, mine) : '';
    const myGroups = room ? data.roomGroups.filter(group => group.room === room.did) : [];
    const isMyGroup = (did: string) => myGroups.some(group => group.did === did);
    const placed = (did: string) => RANKS.find(({ id }) => roster?.[id].some(seat => seat.did === did))?.id;
    const owner = useAuthor(room?.owner || '');
    // Who may seat people here: the owner, and a member whose own group the owner has placed.
    const hosts = !!room && !!me && (room.mine || myGroups.some(group => placed(group.did)));
    const seated = new Set<string>(roster ? [room!.owner, ...RANKS.flatMap(({ id }) => roster[id].flatMap(seat => seat.group ? seat.group.members : [seat.did]))] : []);
    const players = [...data.ids.filter(id => !id.away).map(id => ({ did: id.did, name: id.name })), ...data.contacts].filter(p => !seated.has(p.did) && !moving(p.did));

    async function dropOnLevel(rank: Rank, type: string, value: string) {
        if (!room!.mine) return g.note('Only the owner seats people in a level. Drop them on your own group.', true);
        const to = rankDid(room!, rank);
        if (type === 'person') {
            background({ kind: 'seat', did: value, to: rank }, () => km.addGroupMember(to, value), g.note);
        } else {
            const from = JSON.parse(value) as { did: string; rank: Rank; group?: string };
            if (from.group) return g.note("They're seated in a member's group. Only that member can move them.", true);
            if (from.rank === rank) return;
            background({ kind: 'seat', did: from.did, to: rank }, async () => {
                await km.addGroupMember(to, from.did);
                await km.removeGroupMember(rankDid(room!, from.rank), from.did);
            }, g.note);
        }
    }

    async function dropOnGroup(group: string, did: string) {
        if (!isMyGroup(group)) return g.note('Only the member who runs that group seats people in it.', true);
        background({ kind: 'seat', did, to: group }, () => km.addGroupMember(group, did), g.note);
    }

    async function dropOut(type: string, value: string) {
        if (type === 'role' || type === 'skill') {
            if (!room!.mine) return g.note("Only the owner changes the room's cards.", true);
            if (!(await g.ask(`Take the ${value} card out of the room's deck? Members who already hold it keep it.`, 'Take it out'))) return;
            const list = type === 'role' ? 'roles' : 'skills';
            background({ kind: 'leave', deck: type as Deck, name: value }, () => patchRoomData(km, room!.did, c => ({ ...c, [list]: (c[list] || []).filter((x: string) => x !== value) })), g.note);
            return;
        }
        const from = JSON.parse(value) as { did: string; rank: Rank; group?: string };
        if (type === 'group') {
            if (!room!.mine) return g.note('Only the owner takes a group out of the room.', true);
            if (!(await g.ask(`Take this group out of ${room!.name}? Everyone seated in it loses the level it gave them.`, 'Take it out'))) return;
            background({ kind: 'leave', did: from.did }, () => km.removeGroupMember(rankDid(room!, from.rank), from.did), g.note);
            return;
        }
        if (from.group ? !isMyGroup(from.group) : !room!.mine) return g.note(from.group ? 'Only the member who runs that group removes people from it.' : 'Only the owner removes people from a level.', true);
        if (!(await g.ask(`Remove ${g.nameOf(from.did) || 'this member'} from ${from.group ? 'your group' : room!.name}? The history log keeps what was recorded.`, 'Remove'))) return;
        background({ kind: 'leave', did: from.did }, () => km.removeGroupMember(from.group || rankDid(room!, from.rank), from.did), g.note);
    }

    async function give(did: string, home: string, can: boolean, deck: Deck, name: string) {
        if (!can) return g.note('Only whoever seated this member deals them cards.', true);
        const record = records[did] || {};
        if (deck === 'role' ? record.roles?.includes(name) : record.skills?.[name]) return g.note(`They already hold ${name}.`);
        if (pending.some(job => job.kind === 'give' && job.did === did && job.deck === deck && job.name === name)) return;
        background({ kind: 'give', did, deck, name }, () => giveCard(km, mine, room!, home, did, deck, name), g.note);
    }

    async function leave() {
        if (!room) return;
        if (room.mine) {
            if (!(await g.ask(`Close ${room.name} for good? Its three level groups are destroyed and nobody holds a level in it any more. This can't be undone.`, 'Close the room'))) return;
            await g.run('Closing the room…', async () => {
                for (const did of [room.did, room.moderators, room.admins]) await km.revokeDID(did);
            });
        } else {
            if (!(await g.ask(`Take ${room.name} off your table? You keep whatever level you hold; this only removes it from your list.`, 'Take it off'))) return;
            await g.run('Taking it off…', async () => {
                const aliases = await km.listAliases();
                for (const [alias, did] of Object.entries(aliases)) if (did === room.did) await km.removeAlias(alias);
            });
        }
    }

    const seatTile = (did: string, rank: Rank, group?: string) => {
        const can = group ? isMyGroup(group) : room!.mine;
        return (
            <PersonTile key={did} did={did} note={did === mine ? 'You' : undefined} record={records[did]}
                leaving={moving(did)} pending={pending.filter(job => job.kind === 'give' && job.did === did)}
                onClick={() => g.setLift({ kind: 'roomSeat', room: room!.did, did, rank, group })}
                drag={can ? { type: 'seat', value: JSON.stringify({ did, rank, group }) } : undefined}
                accepts={['role', 'skill']} onTake={(type, name) => give(did, group || room!.did, can, type as Deck, name)} />
        );
    };

    return (
        <div className="grid room-grid">
            <section className="zone" style={{ gridArea: 'rooms' }} aria-label="Rooms">
                <header><h2>Rooms</h2><span>You own or follow</span></header>
                <div className="zone-body deck-list top">
                    {data.rooms.map(r => (
                        <button key={r.did} className={r.did === room?.did ? 'gold' : ''} onClick={() => pick(r.did)}>{r.name}{r.mine ? ' · yours' : ''}</button>
                    ))}
                    {me ? (
                        <>
                            <button className="ghost" onClick={() => g.setLift({ kind: 'openRoom' })}>Open a new room</button>
                            <button className="ghost" onClick={() => g.setLift({ kind: 'joinRoom' })}>Add a room by DID</button>
                        </>
                    ) : <p className="soon">No one is seated</p>}
                    {room && <hr />}
                    {room && room.mine && <button onClick={() => g.setLift({ kind: 'placeGroup', room: room.did })}>Place a member's group</button>}
                    {room && !room.mine && me && myGroups.map(group => !placed(group.did) && (
                        <button key={group.did} onClick={() => g.setLift({ kind: 'roomGroup', room: room.did, did: group.did })}>Your group · not placed yet</button>
                    ))}
                    {room && !room.mine && me && !myGroups.length && (
                        <button onClick={() => g.run('Starting your group…', async () => {
                            const did = await km.createGroup(`${me.name}'s group`);
                            await km.mergeData(did, { cardRoom: { v: 1, groupOf: room.did } });
                        })}>Start your own group</button>
                    )}
                    {room && <button onClick={() => g.setLift({ kind: 'checkRank', room: room.did })}>Check someone's level</button>}
                    {room && <button className="ghost" onClick={() => g.copy(room.did, 'Room DID')}>Copy room DID</button>}
                    {room && me && <button className="ghost" onClick={leave}>{room.mine ? 'Close the room' : 'Take off the table'}</button>}
                </div>
            </section>

            <section className="zone" style={{ gridArea: 'players' }} aria-label="Players">
                <header><h2>Players</h2><span>{hosts ? (room!.mine ? 'Drag onto a level' : 'Drag onto your group') : 'Not seated yet'}</span></header>
                <div className="zone-body">
                    <div className="tray">
                        {hosts && players.map(p => (
                            <PersonTile key={p.did} did={p.did} drag={{ type: 'person', value: p.did }}
                                onClick={() => g.setLift({ kind: 'seatIn', room: room!.did, group: room!.mine ? undefined : myGroups.find(group => placed(group.did))?.did, who: p.did })} />
                        ))}
                        {hosts && <Tile className="room-seat empty" label="Add a player" onClick={() => g.setLift({ kind: 'newContact' })}><span>+</span><small>Add a player</small></Tile>}
                        {!hosts && <p className="soon">{room ? 'The owner, and members who run a group, seat people.' : 'No room on the table'}</p>}
                    </div>
                </div>
            </section>

            <section className="zone out-box" style={{ gridArea: 'out' }} aria-label="Out" {...drop(room ? ['seat', 'group', 'role', 'skill'] : false, dropOut)}>
                <header><h2>Out</h2><span>Drop a card here to remove it</span></header>
            </section>

            <section className="zone spread" style={{ gridArea: 'roster' }} aria-label="The roster">
                <header>
                    <h2>The roster</h2>
                    <span>{room ? room.name : 'No room on the table'}</span>
                    {room && <button className="felt-link" onClick={load}>Deal again</button>}
                </header>
                <div className="zone-body">
                    {!room && <p className="soon">Open a room to start a club, or add one by its DID to see its roster.</p>}
                    {room && problem && <p className="soon">{problem}</p>}
                    {room && !roster && !problem && <p className="soon">Laying out the roster…</p>}
                    {room && roster && (
                        <div className="ladder">
                            <div className="level">
                                <div className="level-name"><strong>Owner</strong><small>Opened the room</small></div>
                                <div className="rung-seats"><PersonTile did={room.owner} note={room.owner === mine ? 'You' : undefined} /></div>
                            </div>
                            {RANKS.map(rank => (
                                <div className="level" key={rank.id} {...drop(['person', 'seat', 'group'], (type, value) => dropOnLevel(rank.id, type, value))}>
                                    <div className="level-name"><strong>{rank.name}</strong><small>{rank.hint}</small></div>
                                    <div className="rung-seats">
                                        {roster[rank.id].filter(seat => !seat.group).map(seat => seatTile(seat.did, rank.id))}
                                        {roster[rank.id].filter(seat => seat.group).map(seat => (
                                            <GroupBox key={seat.did} room={room} seat={seat} rank={rank.id} mine={mine} onSeat={did => dropOnGroup(seat.did, did)}>
                                                {seat.group!.members.map(did => seatTile(did, rank.id, seat.did))}
                                                {arriving(seat.did).map(job => <FaceDown key={job.id} label="Being seated" />)}
                                            </GroupBox>
                                        ))}
                                        {arriving(rank.id).map(job => <FaceDown key={job.id} label="Being seated" />)}
                                        {!roster[rank.id].length && !arriving(rank.id).length && <span className="felt-note small">{room.mine ? 'Drop a player here' : 'No one here yet'}</span>}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </section>

            <DeckZone area="roles" deck="role" title="Role cards" names={setup.roles} room={room} hosts={hosts} pending={pending} />
            <DeckZone area="skills" deck="skill" title="Skill cards" names={setup.skills} room={room} hosts={hosts} pending={pending} />

            <section className="zone" style={{ gridArea: 'seat' }} aria-label="Your seat">
                <header><h2>Your seat</h2>{room && !room.mine && <span>Owner: {owner}</span>}</header>
                <div className="zone-body seat-body">
                    {me ? (
                        <div className="seat-row">
                            <div className="card small seated" role="button" tabIndex={0} onClick={() => g.setLift({ kind: 'id', name: me.name })} aria-label={me.name}><IdentityFace id={me} /></div>
                            {room && roster && <span className={`rank-chip ${myRank || 'none'}`}>{rankName(myRank)}</span>}
                        </div>
                    ) : <p className="soon">Empty chair. Draw an identity at the Wallet table first.</p>}
                </div>
            </section>
        </div>
    );
}

// The room's role or skill cards, laid out to be dragged onto a member.
function DeckZone({ area, deck, title, names, room, hosts, pending }: { area: string; deck: Deck; title: string; names: string[]; room?: Room; hosts: boolean; pending: Job[] }) {
    const g = useGame();
    return (
        <section className="zone" style={{ gridArea: area }} aria-label={title}>
            <header><h2>{title}</h2><span>{hosts ? 'Drag onto a member' : `What this room ${deck === 'role' ? 'hands out' : 'tracks'}`}</span></header>
            <div className="zone-body">
                <div className="tray">
                    {names.map(name => (
                        <Tile key={name} className={`deck-card ${deck} ${pending.some(job => job.kind === 'leave' && job.deck === deck && job.name === name) ? 'leaving' : ''}`} label={`${name} ${deck} card`} drag={hosts ? { type: deck, value: name } : undefined}
                            onClick={() => g.note(hosts ? `Drag ${name} onto a member, or lift a member's card and give it there.` : `${name} is a ${deck} in this room.`)}>
                            <b>{deck === 'role' ? '♦' : '♣'}</b>
                            <strong>{name}</strong>
                            <small>{deck === 'role' ? 'Role' : 'Skill'}</small>
                        </Tile>
                    ))}
                    {pending.filter(job => job.kind === 'deck' && job.deck === deck && !names.includes(job.name!)).map(job => <FaceDown key={job.id} label={`Printing ${job.name}`} />)}
                    {room?.mine && <Tile className="room-seat empty" label={`New ${deck} card`} onClick={() => g.setLift({ kind: 'deckCard', room: room.did, deck })}><span>+</span><small>New {deck}</small></Tile>}
                    {!names.length && !room?.mine && <p className="soon">{room ? 'None printed yet' : 'No room on the table'}</p>}
                </div>
            </div>
        </section>
    );
}

// A member's own group, placed in a level: a box of the people it seats.
function GroupBox({ room, seat, rank, mine, onSeat, children }: { room: Room; seat: Seat; rank: Rank; mine: string; onSeat: (did: string) => void; children: React.ReactNode }) {
    const g = useGame();
    const owner = useAuthor(seat.group!.owner);
    const own = seat.group!.owner === mine;
    return (
        <div className="group-box" {...drop(['person'], (_, did) => onSeat(did))}
            draggable={room.mine} onDragStart={room.mine ? e => { e.dataTransfer.setData('card/group', JSON.stringify({ did: seat.did, rank })); e.dataTransfer.effectAllowed = 'move'; } : undefined}>
            <button className="group-tab" disabled={!room.mine && !own} onClick={() => g.setLift({ kind: 'roomGroup', room: room.did, did: seat.did, rank })}>{own ? 'Your group' : `${owner}'s group`}</button>
            <div className="rung-seats">
                {children}
                {!seat.group!.members.length && <span className="felt-note small">{own ? 'Drop a player here' : 'Empty'}</span>}
            </div>
        </div>
    );
}

// Print a new role or skill card for the room.
export function DeckCardSlip({ room: roomDid, deck }: { room: string; deck: Deck }) {
    const g = useGame();
    const room = useRoom(roomDid);
    const [name, setName] = useState('');
    if (!room) return null;
    async function print() {
        const title = name.trim().slice(0, 40);
        g.setLift(null);
        background({ kind: 'deck', deck, name: title }, () => addToDeck(g.km, room!, deck, title), g.note);
    }
    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); if (name.trim()) print(); }}>
            <h2>New {deck} card</h2>
            <p>{deck === 'role'
                ? 'A role is a title a member holds, such as Treasurer. It gives no authority; that comes from their level.'
                : 'A skill is something a member is rated on, from 1 to 5.'} Dealing it to a member puts it on the roster and gives them a credential to hold in their own wallet.</p>
            <label>Name on the card
                <input value={name} onChange={e => setName(e.target.value)} placeholder={deck === 'role' ? 'Treasurer' : 'Strategy'} maxLength={40} autoFocus />
            </label>
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={!name.trim()}>Print it</button>
            </div>
        </form>
    );
}

const useRoom = (did: string) => useGame().data.rooms.find(room => room.did === did);

export function OpenRoomSlip() {
    const g = useGame();
    const { km, data } = g;
    const [name, setName] = useState('');
    const [registry, setRegistry] = useState(data.registries.includes('hyperswarm') ? 'hyperswarm' : data.registries[0] || '');
    const me = data.me!;

    async function open() {
        const title = name.trim();
        if (!title) return;
        const done = await g.run('Opening the room…', async () => {
            const options = { registry };
            const members = await km.createGroup(`${title} · Members`, options);
            const moderators = await km.createGroup(`${title} · Moderators`, options);
            const admins = await km.createGroup(`${title} · Admins`, options);
            // Each rank holds the one above it, so a higher rank passes every lower check.
            await km.addGroupMember(admins, me.did);
            await km.addGroupMember(moderators, admins);
            await km.addGroupMember(members, moderators);
            await km.mergeData(admins, { cardRoom: { v: 1, rankOf: members, rank: 'admins' } });
            await km.mergeData(moderators, { cardRoom: { v: 1, rankOf: members, rank: 'moderators' } });
            await km.mergeData(members, { cardRoom: { v: 1, name: title, moderators, admins } });
            localStorage.setItem('cardTable.room', members);
            return members;
        });
        if (done) { g.note(`${title} is open. You are its owner.`); g.setLift(null); }
    }

    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); open(); }}>
            <h2>Open a new room</h2>
            <p>A room is a club with ranks: an owner, admins, moderators and members. You become its owner. Its roster is public to anyone who has the room's DID.</p>
            <label>Room name
                <input value={name} onChange={e => setName(e.target.value)} placeholder="Night Owls" autoFocus />
            </label>
            <label>Registry
                <select value={registry} onChange={e => setRegistry(e.target.value)}>{data.registries.map(r => <option key={r}>{r}</option>)}</select>
            </label>
            <span className="hint">A room on the local registry can only be seen from this node.</span>
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={!name.trim()}>Open the room</button>
            </div>
        </form>
    );
}

export function JoinRoomSlip() {
    const g = useGame();
    const { km } = g;
    const [did, setDid] = useState('');
    const [problem, setProblem] = useState('');

    async function add() {
        setProblem('');
        const found = await g.run('Looking for the room…', async () => {
            const doc = await km.resolveDID(did.trim()) as any;
            const room = doc?.didDocumentData?.cardRoom;
            if (!room?.moderators) throw new Error("That DID isn't a card room.");
            const taken = Object.keys(await km.listAliases());
            let alias = room.name || 'Room';
            for (let n = 2; taken.includes(alias); n++) alias = `${room.name} ${n}`;
            await km.addAlias(alias, doc.didDocument.id);
            localStorage.setItem('cardTable.room', doc.didDocument.id);
            return alias;
        });
        if (found) { g.note(`${found} is on your table.`); g.setLift(null); }
    }

    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); add(); }}>
            <h2>Add a room by DID</h2>
            <p>Ask the room's owner for its DID. Adding it shows you the roster and your rank; it doesn't make you a member.</p>
            <label>Room DID
                <input value={did} onChange={e => setDid(e.target.value)} placeholder="did:cid:…" spellCheck={false} autoFocus />
            </label>
            {problem && <p className="problem">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={!did.trim().startsWith('did:')}>Add the room</button>
            </div>
        </form>
    );
}

// Pick a person: one of your identities, a calling card, or a DID.
function PersonPicker({ value, onChange }: { value: string; onChange: (did: string) => void }) {
    const g = useGame();
    const people = [...g.data.ids.filter(id => !id.current).map(id => ({ did: id.did, name: id.name })), ...g.data.contacts];
    return (
        <>
            {people.length > 0 && (
                <div className="row wrap">
                    {people.map(p => <button type="button" key={p.did} className={value === p.did ? 'gold' : ''} onClick={() => onChange(p.did)}>{p.name}</button>)}
                </div>
            )}
            <label>Or paste a DID
                <input value={value} onChange={e => onChange(e.target.value.trim())} placeholder="did:cid:…" spellCheck={false} />
            </label>
        </>
    );
}

// Seat someone: the owner into a rank, or a member into their own group.
export function SeatInSlip({ room: roomDid, group, who: first }: { room: string; group?: string; who?: string }) {
    const g = useGame();
    const room = useRoom(roomDid);
    const [did, setDid] = useState(first || '');
    const [rank, setRank] = useState<Rank>('members');
    const who = useAuthor(did);
    if (!room) return null;

    async function seat() {
        const target = group || rankDid(room!, rank);
        const ok = await g.run('Seating…', async () => {
            const doc = await g.km.resolveDID(did) as any;
            if (doc?.didDocumentRegistration?.type !== 'agent') throw new Error("That DID isn't a person's identity.");
            return g.km.addGroupMember(target, did);
        });
        if (ok) { g.note(`${who} is seated${group ? ' in your group' : ` as ${rankName(rank).toLowerCase()}`}.`); g.setLift(null); }
    }

    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); seat(); }}>
            <h2>{group ? 'Seat someone in your group' : `Seat someone in ${room.name}`}</h2>
            <PersonPicker value={did} onChange={setDid} />
            {!group && (
                <label>Rank
                    <select value={rank} onChange={e => setRank(e.target.value as Rank)}>{RANKS.map(r => <option key={r.id} value={r.id}>{r.one}</option>)}</select>
                </label>
            )}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={!did.startsWith('did:')}>Seat</button>
            </div>
        </form>
    );
}

// One member's card: rank, roles and skills on the front, the history log on the back.
// The owner edits the people seated in a rank; a member edits the people in their own group.
export function RoomSeatSlip({ room: roomDid, did, rank, group }: { room: string; did: string; rank: string; group?: string }) {
    const g = useGame();
    const { km, data } = g;
    const room = useRoom(roomDid);
    const name = useAuthor(did);
    const [setup, setSetup] = useState<Setup>({ roles: [], skills: [] });
    const [record, setRecord] = useState<MemberRecord | null>(null);
    const [back, setBack] = useState(false);
    const [log, setLog] = useState<LogEntry[] | null>(null);
    const [note, setNote] = useState('');
    const home = group || roomDid;
    const can = !!room && (group ? data.roomGroups.some(mine => mine.did === group) : room.mine);

    const read = useCallback(async () => {
        const [roomDoc, homeDoc] = await Promise.all([km.resolveDID(roomDid), km.resolveDID(home)]) as any[];
        const cardRoom = roomDoc.didDocumentData?.cardRoom || {};
        setSetup({ roles: cardRoom.roles || [], skills: cardRoom.skills || [] });
        setRecord(homeDoc.didDocumentData?.cardRoom?.people?.[did] || {});
    }, [km, roomDid, home, did]);
    useEffect(() => { read().catch(() => setRecord({})); }, [read]);
    useEffect(() => { if (back && room) { setLog(null); historyOf(km, room, did).then(setLog, () => setLog([])); } }, [back, record]);

    if (!room) return null;
    const from = group || rankDid(room, rank as Rank);

    const me = data.me?.did || '';
    // Write one change to this member's record, then read it back.
    async function write(label: string, change: (record: MemberRecord) => MemberRecord) {
        const ok = await g.run(label, () => patchPerson(km, home, did, change), false);
        if (ok) await read();
        return ok;
    }
    // Roles and skills are dealt as credentials as well as written on the roster.
    // The card shows the change at once; the writes follow in the background.
    function deal(job: Omit<Job, 'id'>, shown: (record: MemberRecord) => MemberRecord, action: () => Promise<unknown>) {
        setRecord(r => shown({ ...(r || {}) }));
        background(job, action, g.note, () => { read().catch(() => undefined); });
    }
    function toggleRole(role: string) {
        const has = !!record?.roles?.includes(role);
        deal({ kind: has ? 'take' : 'give', did, deck: 'role', name: role },
            r => ({ ...r, roles: has ? (r.roles || []).filter(x => x !== role) : [...(r.roles || []), role] }),
            () => has ? takeCard(km, home, did, 'role', role) : giveCard(km, me, room!, home, did, 'role', role));
    }
    function setSkill(skill: string, level: number) {
        deal({ kind: level ? 'give' : 'take', did, deck: 'skill', name: skill },
            r => { const skills = { ...(r.skills || {}) }; if (level) skills[skill] = level; else delete skills[skill]; return { ...r, skills }; },
            () => setLevel(km, me, room!, home, did, skill, level));
    }
    async function addNote() {
        const text = note.trim();
        if (!text) return;
        if (await write('Writing in the log…', r => ({ ...r, notes: [...(r.notes || []), { at: new Date().toISOString(), text }] }))) setNote('');
    }
    function move(to: Rank) {
        g.setLift(null);
        background({ kind: 'seat', did, to }, async () => {
            await km.addGroupMember(rankDid(room!, to), did);
            await km.removeGroupMember(from, did);
        }, g.note);
    }
    async function remove() {
        if (!(await g.ask(`Remove ${name} from ${group ? 'your group' : room!.name}? The history log keeps what was recorded.`, 'Remove'))) return;
        g.setLift(null);
        background({ kind: 'leave', did }, () => km.removeGroupMember(from, did), g.note);
    }

    const roles = record?.roles || [];
    const shownRoles = can ? [...new Set([...setup.roles, ...roles])] : roles;
    const shownSkills = can ? [...new Set([...setup.skills, ...Object.keys(record?.skills || {})])] : Object.keys(record?.skills || {});

    return (
        <div className="slip wide press-slip member-card">
            <div className="row"><span className="byline"><Crest did={did} size={28} /> <strong>{name}</strong></span><span className="hint" title={did}>{shortDid(did)}</span></div>
            <p>{rankName(rank)} of {room.name}{group ? `, seated in ${data.roomGroups.some(mine => mine.did === group) ? 'your group' : "a member's group"}` : ''}.</p>
            {!record && <p className="hint">Reading the card…</p>}
            {record && !back && (
                <>
                    <h3>Roles</h3>
                    <div className="row wrap">
                        {shownRoles.map(role => (
                            <button key={role} className={`pill ${roles.includes(role) ? 'on' : ''}`} disabled={!can} aria-pressed={roles.includes(role)} onClick={() => toggleRole(role)}>{role}</button>
                        ))}
                        {!shownRoles.length && <span className="hint">{can ? 'This room has no role cards yet.' : 'None'}</span>}
                    </div>
                    <h3>Skills</h3>
                    <div className="skills">
                        {shownSkills.map(skill => {
                            const level = record.skills?.[skill] || 0;
                            return (
                                <div className="skill" key={skill}>
                                    <span>{skill}</span>
                                    <span className="dots" role="group" aria-label={`${skill}: ${level} of 5`}>
                                        {[1, 2, 3, 4, 5].map(n => (
                                            <button key={n} className={n <= level ? 'on' : ''} disabled={!can} aria-label={`Set ${skill} to ${n}`} onClick={() => setSkill(skill, n === level ? 0 : n)} />
                                        ))}
                                    </span>
                                </div>
                            );
                        })}
                        {!shownSkills.length && <span className="hint">{can ? 'This room has no skill cards yet.' : 'None'}</span>}
                    </div>
                </>
            )}
            {record && back && (
                <>
                    <h3>History log</h3>
                    <p className="hint">Read from the signed record of the room's groups. Nobody can edit or delete it.</p>
                    {!log && <p className="hint">Reading the record…</p>}
                    {log && (
                        <ul className="room-log">
                            {log.map((entry, i) => <li key={i}><time>{entry.at ? new Date(entry.at).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}</time><span>{entry.text} <By did={entry.by} /></span></li>)}
                            {!log.length && <li><span>Nothing recorded yet.</span></li>}
                        </ul>
                    )}
                    {can && (
                        <form className="row" onSubmit={e => { e.preventDefault(); addNote(); }}>
                            <input value={note} onChange={e => setNote(e.target.value)} placeholder="Write an entry for the log" aria-label="Log entry" maxLength={280} />
                            <button type="submit" disabled={!note.trim()}>Add</button>
                        </form>
                    )}
                    {can && <span className="hint">A log entry is public and permanent.</span>}
                </>
            )}
            <div className="row wrap">
                <button onClick={() => setBack(b => !b)}>{back ? 'Turn back' : 'Turn over for the log'}</button>
                {room.mine && !group && RANKS.filter(r => r.id !== rank).map(r => <button key={r.id} onClick={() => move(r.id)}>Make {r.one.toLowerCase()}</button>)}
                {can && record && !back && <span className="hint">Each role and skill is also a credential in their wallet.</span>}
                <button onClick={() => g.copy(did, 'DID')}>Copy DID</button>
                {can && <button className="danger" onClick={remove}>Remove</button>}
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

function By({ did }: { did: string }) {
    const name = useAuthor(did);
    return did ? <i>by {name}</i> : null;
}

// The owner sets up the roles and skills this room uses.
export function RoomSetupSlip({ room: roomDid }: { room: string }) {
    const g = useGame();
    const room = useRoom(roomDid);
    const [roles, setRoles] = useState<string | null>(null);
    const [skills, setSkills] = useState('');
    useEffect(() => {
        g.km.resolveDID(roomDid).then((doc: any) => {
            const cardRoom = doc.didDocumentData?.cardRoom || {};
            setRoles((cardRoom.roles || []).join('\n'));
            setSkills((cardRoom.skills || []).join('\n'));
        });
    }, [roomDid]);
    if (!room) return null;
    const list = (text: string) => [...new Set(text.split(/[\n,]/).map(line => line.trim().slice(0, 40)).filter(Boolean))].slice(0, 40);

    async function save() {
        const ok = await g.run('Saving…', () => patchRoomData(g.km, roomDid, cardRoom => ({ ...cardRoom, roles: list(roles || ''), skills: list(skills) })), false);
        if (ok) { g.note('Roles and skills are set.'); g.setLift(null); }
    }

    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); save(); }}>
            <h2>Roles and skills</h2>
            <p>The lists {room.name} uses. A role is a label a member holds, such as Treasurer; it gives no authority, which comes from rank. A skill has a level from 1 to 5.</p>
            {roles === null ? <p className="hint">Reading…</p> : (
                <>
                    <label>Roles, one per line
                        <textarea rows={5} value={roles} onChange={e => setRoles(e.target.value)} placeholder={'Treasurer\nRecruiter'} />
                    </label>
                    <label>Skills, one per line
                        <textarea rows={5} value={skills} onChange={e => setSkills(e.target.value)} placeholder={'Strategy\nTeaching'} />
                    </label>
                </>
            )}
            <span className="hint">Taking a name off a list doesn't take it from members who already have it.</span>
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={roles === null}>Save</button>
            </div>
        </form>
    );
}

// A member's group: its owner seats people in it; the room's owner moves it between ranks or takes it out.
export function RoomGroupSlip({ room: roomDid, did, rank }: { room: string; did: string; rank?: string }) {
    const g = useGame();
    const { km, data } = g;
    const room = useRoom(roomDid);
    const mine = data.roomGroups.some(group => group.did === did);
    if (!room) return null;

    async function move(to: Rank) {
        const ok = await g.run('Moving the group…', async () => {
            await km.addGroupMember(rankDid(room!, to), did);
            if (rank) await km.removeGroupMember(rankDid(room!, rank as Rank), did);
            return true;
        });
        if (ok) g.setLift(null);
    }
    async function takeOut() {
        if (!(await g.ask(`Take this group out of ${room!.name}? Everyone seated in it loses the rank it gave them.`, 'Take it out'))) return;
        const ok = await g.run('Taking it out…', () => km.removeGroupMember(rankDid(room!, rank as Rank), did));
        if (ok) g.setLift(null);
    }
    async function destroy() {
        if (!(await g.ask('Destroy your group? Everyone seated in it loses the rank it gave them. This can\'t be undone.', 'Destroy'))) return;
        const ok = await g.run('Destroying…', () => km.revokeDID(did));
        if (ok) g.setLift(null);
    }

    return (
        <div className="slip press-slip">
            <h2>{mine ? 'Your group' : 'A member\'s group'}</h2>
            {mine && !rank && <p>The owner hasn't placed your group in a rank yet. Send them its DID: once they place it, everyone you seat in it holds that rank.</p>}
            {mine && rank && <p>Placed with the {RANKS.find(r => r.id === rank)?.name.toLowerCase()}. Everyone you seat here holds that rank, and you can seat and remove them without the owner.</p>}
            {!mine && <p>Its owner seats and removes people in it. You decide which rank it sits in, or take it out of the room.</p>}
            <div className="row wrap">
                {mine && <button className="gold" onClick={() => g.setLift({ kind: 'seatIn', room: room.did, group: did })}>Seat someone</button>}
                <button onClick={() => g.copy(did, 'Group DID')}>Copy group DID</button>
                {room.mine && RANKS.filter(r => r.id !== rank).map(r => <button key={r.id} onClick={() => move(r.id)}>Move to {r.name.toLowerCase()}</button>)}
                {room.mine && rank && <button className="danger" onClick={takeOut}>Take it out</button>}
                {mine && <button className="danger" onClick={destroy}>Destroy</button>}
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// The owner places a member's own group in a rank.
export function PlaceGroupSlip({ room: roomDid }: { room: string }) {
    const g = useGame();
    const room = useRoom(roomDid);
    const [did, setDid] = useState('');
    const [rank, setRank] = useState<Rank>('members');
    if (!room) return null;

    async function place() {
        const ok = await g.run('Placing the group…', async () => {
            const doc = await g.km.resolveDID(did.trim()) as any;
            if (!doc?.didDocumentData?.group) throw new Error("That DID isn't a group.");
            if (doc.didDocumentData.cardRoom?.groupOf !== room!.did) throw new Error("That group wasn't made for this room.");
            return g.km.addGroupMember(rankDid(room!, rank), doc.didDocument.id);
        });
        if (ok) { g.note('The group is placed. Its owner can now seat people in it.'); g.setLift(null); }
    }

    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); place(); }}>
            <h2>Place a member's group</h2>
            <p>This is how you delegate. A member starts their own group for this room and sends you its DID. Everyone they seat in it holds the rank you place it in, until you take the group out.</p>
            <label>Group DID
                <input value={did} onChange={e => setDid(e.target.value)} placeholder="did:cid:…" spellCheck={false} autoFocus />
            </label>
            <label>Rank its people hold
                <select value={rank} onChange={e => setRank(e.target.value as Rank)}>{RANKS.map(r => <option key={r.id} value={r.id}>{r.one}</option>)}</select>
            </label>
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit" disabled={!did.trim().startsWith('did:')}>Place it</button>
            </div>
        </form>
    );
}

// Anyone can check a rank: the answer comes from the room's groups, not from this table.
export function CheckRankSlip({ room: roomDid }: { room: string }) {
    const g = useGame();
    const room = useRoom(roomDid);
    const [did, setDid] = useState('');
    const [answer, setAnswer] = useState('');
    const name = useAuthor(did);
    if (!room) return null;

    async function check() {
        setAnswer('');
        const rank = await g.run('Checking…', async () => {
            if (did === room!.owner) return 'owner';
            for (const { id } of RANKS) if (await g.km.testGroup(rankDid(room!, id), did)) return id;
            return 'none';
        }, false);
        if (rank) setAnswer(rank === 'none' ? `${name} holds no rank in ${room!.name}.` : `${name} is ${rank === 'owner' ? 'the owner' : `${/^[aeiou]/.test(rank) ? 'an' : 'a'} ${rankName(rank).toLowerCase()}`} of ${room!.name}.`);
    }

    return (
        <form className="slip press-slip" onSubmit={e => { e.preventDefault(); check(); }}>
            <h2>Check someone's rank</h2>
            <PersonPicker value={did} onChange={value => { setDid(value); setAnswer(''); }} />
            {answer && <p className="answer" role="status">{answer}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Put down</button>
                <button className="gold" type="submit" disabled={!did.startsWith('did:')}>Check</button>
            </div>
        </form>
    );
}
