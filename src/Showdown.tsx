// The showdown: what you do when someone hands you a slip.
//
// A request slip is a Keymaster challenge: you show who you are and any cards
// asked for, once. A permission slip is a Keymaster grant request: an app asks
// to act in your name, and signing it leaves a standing permit on the table.
import { useEffect, useState } from 'react';
import { GRANT_LINK_PREFIX, grantIn, grantRequestIn, grantRequestOf } from '@didcid/keymaster/grant';
import { useGame, CredCard, Permit } from './game';
import { Card, CardBack, CredentialFace, IdentityFace, Portrait } from './cards';
import { hash, shortDid, suitColor, SUITS } from './crest';

const CHALLENGE_LINK_PREFIX = 'archon://auth?challenge=';

interface Request {
    schema: string;
    issuers?: string[];
}

interface RequestSlip {
    kind: 'request';
    did: string;
    requester: string;
    description: string;
    callback: string;
    requests: Request[];
    suits: string[];
}

interface PermissionSlip {
    kind: 'permission';
    did: string;
    app: string;
    client: string;
    name: string;
    actions: string[];
    expiresAt?: string;
    registries: string[];
}

interface Shown {
    responseDid: string;
    fulfilled: number;
    requested: number;
    delivered: boolean;
}

const REFUSALS: Record<string, string> = {
    'deleted': 'That permission slip was withdrawn.',
    'changed': "That permission slip was altered after it was written, so it can't be trusted.",
    'invalid': 'That permission slip is malformed.',
    'not-an-asset': "That DID isn't a slip.",
    'not-a-request': "That DID isn't a slip.",
};

export function appColor(app: string): string {
    return SUITS[hash(`app:${app}`) % SUITS.length];
}

// A slip can be handed over as a bare DID or as an archon://auth link.
function slipDid(text: string): string {
    const value = text.trim();
    for (const prefix of [GRANT_LINK_PREFIX, CHALLENGE_LINK_PREFIX]) {
        if (value.startsWith(prefix)) {
            return decodeURIComponent(value.slice(prefix.length));
        }
    }
    return value;
}

// The same rule Keymaster applies when it builds the response: a card meets a
// request when its schema matches and, if issuers are named, its issuer is one
// of them. Keymaster makes the final pick; this only previews it.
function preview(requests: Request[], hand: CredCard[]): (CredCard | null)[] {
    const taken = new Set<string>();
    return requests.map(request => {
        const card = hand.find(c =>
            !taken.has(c.did) &&
            c.schemaDid === request.schema &&
            (!request.issuers?.length || request.issuers.includes(c.vc.issuer)));
        if (card) taken.add(card.did);
        return card || null;
    });
}

export default function Showdown() {
    const g = useGame();
    const { km, data } = g;
    const [input, setInput] = useState('');
    const [problem, setProblem] = useState('');
    const [slip, setSlip] = useState<RequestSlip | PermissionSlip | null>(null);

    async function read() {
        const did = slipDid(input);
        if (!did.startsWith('did:')) {
            setProblem('Paste the DID or link you were handed.');
            return;
        }
        const loaded = await g.run('Reading it…', async () => {
            const doc = await km.resolveDID(did);

            if (grantRequestIn(doc.didDocumentData)) {
                const asked = grantRequestOf(doc as any);
                if ('refused' in asked) throw new Error(REFUSALS[asked.refused]);
                return {
                    kind: 'permission',
                    did,
                    app: asked.app,
                    client: asked.client,
                    name: asked.request.name || asked.app,
                    actions: asked.request.actions || [],
                    expiresAt: asked.request.expiresAt,
                    registries: asked.request.registries,
                } as PermissionSlip;
            }

            const challenge = (doc.didDocumentData as any)?.challenge;
            if (!challenge) {
                await route(did, doc);
                return null;
            }
            const requests: Request[] = challenge.credentials || [];
            const suits = await Promise.all(requests.map(async request => {
                if (g.nameOf(request.schema)) return g.nameOf(request.schema);
                const schema = await km.getSchema(request.schema).catch(() => null) as any;
                return schema?.title || 'card';
            }));
            return {
                kind: 'request',
                did,
                requester: doc.didDocument?.controller || '',
                description: challenge.description || '',
                callback: challenge.callback || '',
                requests,
                suits,
            } as RequestSlip;
        }, false);
        if (loaded) setSlip(loaded);
        if (loaded !== undefined) setInput('');
    }

    // Anything that isn't a request or a permission slip isn't answered on the
    // felt: it is sent to the zone where it belongs.
    async function route(did: string, doc: any) {
        const content = doc.didDocumentData || {};
        if (doc.didDocumentMetadata?.deactivated) throw new Error('That DID was burned or revoked.');

        if (doc.didDocumentRegistration?.type === 'agent') {
            const mine = data.ids.find(id => id.did === did);
            const known = data.contacts.find(c => c.did === did);
            if (mine) g.note(`That's your own identity, ${mine.name}`);
            else if (known) g.setLift({ kind: 'contact', name: known.name });
            else g.setLift({ kind: 'newContact', did });
            return;
        }
        // A permit: a grant some identity gave an app. Keymaster only lists the
        // grants a wallet remembers owning, and a wallet recovered from an older
        // backup has forgotten newer ones. Reading the permit's DID puts it back.
        const held = grantIn(content);
        if (held) {
            const giver = doc.didDocument?.controller || '';
            const mine = data.ids.find(id => id.did === giver);
            if (!mine) {
                g.note(`That's a permit ${g.nameOf(giver) || shortDid(giver)} gave to an app. Only they can change it.`);
                return;
            }
            if (!data.permits.some(p => p.did === did)) {
                await km.addToOwned(did, mine.did);
                // Reading doesn't reset the table by itself, so lay the permits out again.
                await g.refresh();
            }
            if (mine.current) {
                g.note('That permit is yours. It is back with your permits.');
                g.setLift({ kind: 'permit', did });
            } else {
                g.note(`That permit belongs to ${mine.name}. Take that seat to see it with your permits.`);
            }
            return;
        }
        if (content.schema) {
            if (data.stock.some(s => s.did === did)) g.note(`You already have that card stock, ${g.nameOf(did)}`);
            else g.setLift({ kind: 'addStock', did });
            return;
        }
        if (content.group) {
            if (data.bundles.some(b => b.did === did)) g.setLift({ kind: 'bundle', did });
            else g.setLift({ kind: 'raw', title: `${content.name || 'A'} bundle`, json: content.group.members });
            return;
        }
        if (content.vault) {
            // A sealed vault that opens as a letter goes to the mail slot.
            const message = await km.getDmailMessage(did).catch(() => null);
            if (!message) {
                // Not a letter: a strongbox. Keep it on the table if this identity holds a key.
                const kept = data.boxes.find(b => b.did === did);
                if (!kept) {
                    await km.listVaultItems(did).catch(() => {
                        throw new Error("That's a strongbox, and the identity in your seat doesn't hold a key to it.");
                    });
                    const owner = doc.didDocument?.controller || '';
                    const aliases = await km.listAliases();
                    const base = `${g.nameOf(owner) || shortDid(owner)}'s strongbox`;
                    let name = base;
                    for (let n = 2; aliases[name]; n++) name = `${base} ${n}`;
                    await km.addAlias(name, did);
                    await g.refresh();
                    g.note('You hold a key. The strongbox is in your vault.');
                }
                g.setLift({ kind: 'box', did });
                return;
            }
            if (!data.letters.some(l => l.did === did)) {
                await km.importDmail(did);
                await g.refresh();
            }
            g.setLift({ kind: 'letter', did });
            return;
        }
        if (content.encrypted) {
            // Sealed for one reader: a card dealt to you, or an answer to your request.
            const sealed = await km.decryptJSON(did).catch(() => null) as any;
            if (sealed?.response) {
                g.setLift({ kind: 'checkAnswer', did });
            } else if (sealed?.credentialSubject) {
                if (data.hand.some(c => c.did === did)) {
                    g.setLift({ kind: 'cred', did });
                } else if (sealed.credentialSubject.id !== data.me!.did) {
                    throw new Error("That card wasn't dealt to the identity in your seat.");
                } else if (await km.acceptCredential(did)) {
                    await g.refresh();
                    g.note('The card is in your hand, face down');
                }
            } else {
                throw new Error(sealed ? "The table doesn't know what to do with that yet." : "That's sealed for someone else.");
            }
            return;
        }
        if (data.assets.some(a => a.did === did)) g.setLift({ kind: 'asset', did });
        else g.setLift({ kind: 'handed', did });
    }

    function clear() {
        setSlip(null);
        setProblem('');
    }

    if (slip?.kind === 'request') return <RequestShow slip={slip} onClear={clear} />;
    if (slip?.kind === 'permission') return <PermissionShow slip={slip} onClear={clear} />;

    return (
        <form className="show-idle" onSubmit={e => { e.preventDefault(); read(); }}>
            <h2>Showdown</h2>
            <p>Paste anything someone hands you: a request, a permission slip, a card, a picture, a letter, a strongbox, or their own DID.</p>
            <div className="row">
                <input
                    aria-label="DID or link you were handed"
                    value={input}
                    onChange={e => { setInput(e.target.value); setProblem(''); }}
                    placeholder="did:cid:bagaaiera…"
                />
                <button className="gold" type="submit">Read it</button>
            </div>

            {problem && <p className="problem on-felt" role="alert">{problem}</p>}
        </form>
    );
}

// Answering a challenge: your identity is the ante, matching cards go in face
// down, and tapping the token turns them over for that one player.
function RequestShow({ slip, onClear }: { slip: RequestSlip; onClear: () => void }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const [shown, setShown] = useState<Shown | null>(null);

    const matches = preview(slip.requests, data.hand);
    const found = matches.filter(Boolean).length;
    const complete = found === slip.requests.length;
    const requesterName = slip.requester === me.did ? 'You' : g.nameOf(slip.requester) || 'Unknown player';

    const committedDids = matches.filter(Boolean).map(c => c!.did).join(',');
    useEffect(() => {
        g.setCommitted(committedDids ? committedDids.split(',') : []);
        return () => g.setCommitted([]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [committedDids]);

    async function show() {
        if (!complete && !(await g.ask(`You only hold ${found} of the ${slip.requests.length} cards asked for. Show anyway?`, 'Show anyway'))) {
            return;
        }
        const result = await g.run('Showing your cards…', async () => {
            const responseDid = await km.createResponse(slip.did, { retries: 10 });
            const answer = (await km.decryptJSON(responseDid) as any)?.response || {};
            let delivered = false;
            if (slip.callback) {
                const reply = await fetch(slip.callback, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ response: responseDid }),
                });
                delivered = reply.ok;
            }
            return { responseDid, fulfilled: answer.fulfilled ?? found, requested: answer.requested ?? slip.requests.length, delivered };
        }, false);
        if (result) setShown(result);
    }

    return (
        <div className="show-live">
            <div className="request">
                <div className="who">
                    <Portrait did={slip.requester} size={44} />
                    <div>
                        <strong>{requesterName}</strong>
                        <code title={slip.requester}>{shortDid(slip.requester)}</code>
                    </div>
                </div>
                <div className="paper">
                    <strong>{slip.description || 'Show me'}</strong>
                    <ul>
                        <li><span className="dot" style={{ background: '#5f5e5a' }} /> Who you are</li>
                        {slip.requests.map((request, i) => (
                            <li key={i}>
                                <span className="dot" style={{ background: suitColor(request.schema) }} />
                                A {slip.suits[i]} card{request.issuers?.length ? `, from ${request.issuers.map(d => g.nameOf(d) || shortDid(d)).join(' or ')}` : ''}
                            </li>
                        ))}
                    </ul>
                </div>
            </div>

            <div className="committed">
                <Card className="small" label={`Your identity, ${me.name}`}><IdentityFace id={me} /></Card>
                {matches.map((card, i) => card ? (
                    <Card key={i} className="small" label={shown ? `${card.suit} card, shown` : `${card.suit} card, face down`}>
                        {shown
                            ? <CredentialFace card={card} issuerName={g.nameOf(card.vc.issuer)} />
                            : <CardBack suit={suitColor(card.schemaDid)} />}
                    </Card>
                ) : (
                    <div key={i} className="card small missing" aria-label={`No ${slip.suits[i]} card in your hand`}>
                        <span>No {slip.suits[i]} card</span>
                    </div>
                ))}
            </div>

            <div className="verdict">
                {!shown ? (
                    <>
                        <button className={`token big ${complete ? 'good' : 'bad'}`} onClick={show}>
                            <strong>{slip.requests.length ? `${found} of ${slip.requests.length} matched` : 'Sign in'}</strong>
                            <span>Tap to show</span>
                        </button>
                        <button onClick={onClear}>Fold</button>
                    </>
                ) : (
                    <>
                        <div className={`token big ${shown.fulfilled === shown.requested ? 'good' : 'bad'}`}>
                            <strong>{shown.requested ? `${shown.fulfilled} of ${shown.requested} shown` : 'Signed in'}</strong>
                            <span>{shown.delivered ? 'Sent to them' : 'Hand them your answer'}</span>
                        </div>
                        {!shown.delivered && <code className="answer" title={shown.responseDid}>{shortDid(shown.responseDid)}</code>}
                        {!shown.delivered && <button className="gold" onClick={() => g.copy(shown.responseDid, 'Answer')}>Copy answer</button>}
                        <button onClick={onClear}>Clear the table</button>
                    </>
                )}
            </div>
        </div>
    );
}

function dateOnly(iso?: string): string {
    return iso ? iso.slice(0, 10) : '';
}

function endOfDay(date: string): string {
    return `${date}T23:59:59Z`;
}

// Signing a permission slip: untick what you won't allow, set how long it
// lasts, and press your seal. What's left on the table is a permit.
function PermissionShow({ slip, onClear }: { slip: PermissionSlip; onClear: () => void }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const [allowed, setAllowed] = useState<string[]>(slip.actions);
    const [until, setUntil] = useState(dateOnly(slip.expiresAt));
    const [problem, setProblem] = useState('');

    const mine = slip.client === me.did;
    const wrongRegistry = me.registry === 'local' && !slip.registries.includes('local');
    const blocked = mine
        ? 'You wrote this slip yourself. Seat another identity to sign it.'
        : wrongRegistry
            ? `${me.name} lives on the local registry, and this app only accepts ${slip.registries.join(', ')}.`
            : '';
    const clientName = mine ? 'You' : g.nameOf(slip.client) || 'Unknown app maker';

    function toggle(action: string, on: boolean) {
        setAllowed(list => slip.actions.filter(a => a === action ? on : list.includes(a)));
        setProblem('');
    }

    async function sign() {
        if (slip.actions.length && !allowed.length) {
            setProblem('Allow at least one thing, or decline the slip.');
            return;
        }
        const options: { actions?: string[]; expiresAt?: string | null } = {};
        if (allowed.length < slip.actions.length) options.actions = allowed;
        if (until !== dateOnly(slip.expiresAt)) options.expiresAt = until ? endOfDay(until) : null;

        const did = await g.run('Pressing your seal…', () => km.createGrant(slip.did, options));
        if (did) {
            g.note(`Permit signed for ${slip.name}`);
            onClear();
        }
    }

    return (
        <div className="show-live">
            <div className="request">
                <div className="who">
                    <Portrait did={slip.client} size={44} />
                    <div>
                        <strong>{slip.name}</strong>
                        <code title={slip.client}>{clientName === slip.name ? shortDid(slip.client) : `${clientName} · ${shortDid(slip.client)}`}</code>
                    </div>
                </div>
                <div className="paper permission">
                    <strong>{slip.actions.length ? 'Let me, in your name' : 'Let me act in your name'}</strong>
                    <div className="ticks">
                        {slip.actions.map(action => (
                            <label className="tick" key={action}>
                                <input type="checkbox" checked={allowed.includes(action)} onChange={e => toggle(action, e.target.checked)} />
                                {action}
                            </label>
                        ))}
                    </div>
                    <label className="until">Until
                        <input type="date" value={until} onChange={e => setUntil(e.target.value)} />
                    </label>
                    {!until && <span className="hint">No end date. It lasts until you take it back.</span>}
                </div>
            </div>

            <div className="committed">
                <Card className="small" label={`Signing as ${me.name}`}><IdentityFace id={me} /></Card>
            </div>

            <div className="verdict">
                {blocked ? <p className="problem on-felt" role="alert">{blocked}</p> : (
                    <button className="token big good" onClick={sign}>
                        <strong>{slip.actions.length ? `${allowed.length} of ${slip.actions.length} allowed` : 'Allow'}</strong>
                        <span>Tap to sign</span>
                    </button>
                )}
                {problem && <p className="problem on-felt" role="alert">{problem}</p>}
                <button onClick={onClear}>Decline</button>
            </div>
        </div>
    );
}

function permitLabel(permit: Permit): string {
    if (permit.status === 'unresolved') return "Can't be read right now";
    const count = permit.grant?.actions?.length;
    const scope = count === undefined ? 'Everything' : `${count} ${count === 1 ? 'action' : 'actions'}`;
    return permit.status === 'pending' ? `${scope}, ink drying` : scope;
}

// The standing permits of the seated identity.
export function Permits() {
    const g = useGame();
    const permits = g.data.permits;
    if (!permits.length) return null;
    return (
        <div className="permits" aria-label="Permits">
            <span className="permits-title">Permits</span>
            {permits.map(permit => (
                <button
                    key={permit.did}
                    className={`permit ${permit.status}`}
                    onClick={() => g.setLift({ kind: 'permit', did: permit.did })}
                    title={permit.status === 'pending' ? "Signed, but not yet anchored on its registry" : undefined}
                >
                    <span className="permit-dot" style={{ background: appColor(permit.app || '') }} />
                    <strong>{permit.app || 'Unknown'}</strong>
                    <span>{permitLabel(permit)}</span>
                </button>
            ))}
        </div>
    );
}

// A permit lifted off the rail: change what it allows, or take it back.
export function PermitSlip({ did }: { did: string }) {
    const g = useGame();
    const { km } = g;
    const permit = g.data.permits.find(p => p.did === did);
    const grant = permit?.grant;
    const [allowed, setAllowed] = useState<string[]>(grant?.actions || []);
    const [until, setUntil] = useState(dateOnly(grant?.expiresAt));
    const [problem, setProblem] = useState('');
    if (!permit) return null;

    const actions = grant?.actions || [];
    const changedActions = allowed.length !== actions.length;
    const changedUntil = until !== dateOnly(grant?.expiresAt);

    async function save() {
        if (actions.length && !allowed.length) {
            setProblem('To allow nothing, take the permit back instead.');
            return;
        }
        const changes: { actions?: string[]; expiresAt?: string | null } = {};
        if (changedActions) changes.actions = allowed;
        if (changedUntil) changes.expiresAt = until ? endOfDay(until) : null;
        const ok = await g.run('Rewriting the permit…', () => km.updateGrant(did, changes));
        if (ok) g.note('Permit changed');
    }

    async function takeBack() {
        if (await g.ask(`Take back the ${permit!.app} permit? The app can no longer act in your name.`, 'Take it back')) {
            const ok = await g.run('Taking the permit back…', () => km.revokeGrant(did));
            if (ok) g.setLift(null);
        }
    }

    return (
        <div className="slip">
            <div className="who">
                <span className="permit-disc" style={{ background: appColor(permit.app || '') }} />
                <div>
                    <h2>{permit.app || 'Unknown permit'}</h2>
                    <code title={permit.did}>{shortDid(permit.did)}</code>
                </div>
            </div>
            {grant ? (
                <>
                    <p>
                        Held by {g.nameOf(grant.client) || shortDid(grant.client)} on {permit.registry}.{' '}
                        {permit.status === 'pending' ? "The ink is still drying: it isn't anchored yet." : 'Sealed.'}
                    </p>
                    {actions.length > 0 ? (
                        <div className="ticks">
                            {actions.map(action => (
                                <label className="tick" key={action}>
                                    <input
                                        type="checkbox"
                                        checked={allowed.includes(action)}
                                        onChange={e => { setAllowed(list => actions.filter(a => a === action ? e.target.checked : list.includes(a))); setProblem(''); }}
                                    />
                                    {action}
                                </label>
                            ))}
                        </div>
                    ) : <p>This permit doesn't list actions, so the app decides what it covers.</p>}
                    <label>Until
                        <input type="date" value={until} onChange={e => setUntil(e.target.value)} />
                    </label>
                    {!until && <span className="hint">No end date. It lasts until you take it back.</span>}
                </>
            ) : <p>The node can't read this permit right now. Try again later.</p>}
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row wrap">
                <button onClick={() => g.copy(permit.did, 'Permit DID')}>Copy DID</button>
                {grant && <button className="danger" onClick={takeBack}>Take it back</button>}
                {grant && (changedActions || changedUntil) && <button className="gold" onClick={save}>Save changes</button>}
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}
