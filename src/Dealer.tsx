// The dealer's chair: card stock (schemas), dealing (issuing), the ledger of
// dealt cards, and asking other players to show theirs.
import { useEffect, useState } from 'react';
import { useGame, CredCard, Stock } from './game';
import { Card, CredentialFace, IdentityFace, Portrait, day } from './cards';
import { Crest, shortDid, suitColor } from './crest';
import { Zone } from './Table';

interface Field {
    name: string;
    type: string;
}

function fieldsOf(stock?: Stock): Field[] {
    const props = stock?.schema?.properties || {};
    return Object.keys(props).map(name => ({ name, type: props[name]?.type || 'string' }));
}

export default function Dealer() {
    const g = useGame();
    const { data, km } = g;
    const me = data.me!;
    const [stockDid, setStockDid] = useState(data.stock[0]?.did || '');
    const [to, setTo] = useState(me.did);
    const [values, setValues] = useState<Record<string, string>>({});
    const [until, setUntil] = useState('');
    const [problem, setProblem] = useState('');

    const stock = data.stock.find(s => s.did === stockDid) || data.stock[0];
    const fields = fieldsOf(stock);
    const bundle = data.bundles.find(b => b.did === to);
    const recipients = bundle ? bundle.members : [to];
    const toName = bundle ? bundle.name : to === me.did ? 'yourself' : g.nameOf(to) || shortDid(to);

    useEffect(() => {
        setValues({});
        setProblem('');
    }, [stock?.did]);

    async function deal() {
        if (!stock) return;
        if (!recipients.length) {
            setProblem('That bundle is empty.');
            return;
        }
        const required: string[] = stock.schema?.required || [];
        const missing = required.find(name => !(values[name] || '').trim() && fields.find(f => f.name === name)?.type !== 'boolean');
        if (missing) {
            setProblem(`Fill in ${missing} first.`);
            return;
        }
        const claims: Record<string, unknown> = {};
        for (const field of fields) {
            const raw = (values[field.name] || '').trim();
            if (field.type === 'boolean') claims[field.name] = raw === 'true';
            else if (raw === '') continue;
            else if (field.type === 'number' || field.type === 'integer') claims[field.name] = Number(raw);
            else claims[field.name] = raw;
        }
        const validUntil = until ? new Date(`${until}T23:59:59`).toISOString() : undefined;

        const dealt = await g.run(`Dealing to ${toName}…`, async () => {
            let unsent = 0;
            for (const subject of recipients) {
                const bound = await km.bindCredential(subject, { schema: stock.did, validUntil, claims });
                const did = await km.issueCredential(bound);
                if (subject === me.did) {
                    await km.acceptCredential(did);
                } else {
                    const notice = await km.sendCredential(did).catch(() => null);
                    if (!notice) unsent++;
                }
            }
            return { unsent };
        });
        if (dealt) {
            setValues({});
            g.note(dealt.unsent
                ? `Dealt, but ${dealt.unsent} couldn't be sent. Hand over the card DID from the ledger.`
                : to === me.did ? 'Dealt. The card is face down in your hand.' : data.ids.some(id => id.did === to) ? `Dealt to ${toName}. Take ${toName}'s seat to pick the card up.` : `Dealt to ${toName}`);
        }
    }

    return (
        <div className="grid dealer-grid">
            <Zone area="stock" title="Card stock" hint="Schemas you can print from">
                <div className="stack-list">
                    {data.stock.map(s => (
                        <button
                            key={s.did}
                            className={`stock ${s.did === stock?.did ? 'selected' : ''}`}
                            onClick={() => setStockDid(s.did)}
                            aria-pressed={s.did === stock?.did}
                        >
                            <span className="stock-edge" style={{ background: suitColor(s.did) }} />
                            <strong>{s.name}</strong>
                            {!s.mine && <span>Borrowed</span>}
                        </button>
                    ))}
                    <button className="ghost" onClick={() => g.setLift({ kind: 'newStock' })}>New stock</button>
                    <button className="ghost" onClick={() => g.setLift({ kind: 'addStock' })}>Borrow stock by DID</button>
                </div>
            </Zone>

            <Zone area="seats" title="Players" hint={data.contacts.length || data.ids.length > 1 ? 'Tap who gets the card' : 'Add a player to deal to someone else'}>
                <div className="seats">
                    <Seat did={me.did} name="You" avatarUrl={me.avatarUrl} selected={to === me.did} onPick={() => setTo(me.did)} />
                    {data.ids.filter(id => !id.current && !id.away).map(id => (
                        <Seat key={id.did} did={id.did} name={id.name} avatarUrl={id.avatarUrl} selected={to === id.did} onPick={() => setTo(id.did)} />
                    ))}
                    {data.contacts.map(c => (
                        <Seat key={c.did} did={c.did} name={c.name} avatarUrl={c.avatarUrl} selected={to === c.did} onPick={() => setTo(c.did)} />
                    ))}
                    {data.bundles.map(b => (
                        <button key={b.did} className={`seat ${to === b.did ? 'selected' : ''}`} onClick={() => setTo(b.did)} aria-pressed={to === b.did}>
                            <span className="seat-bundle">{b.members.length}</span>
                            <span>{b.name}</span>
                        </button>
                    ))}
                    <button className="seat add" onClick={() => g.setLift({ kind: 'newContact' })}>
                        <span className="seat-bundle">+</span>
                        <span>Add a player</span>
                    </button>
                </div>
            </Zone>

            <section className="zone blank-zone" style={{ gridArea: 'blank' }} aria-label="Blank card">
                {stock ? (
                    <form className="card blank" onSubmit={e => { e.preventDefault(); deal(); }}>
                        <div className="face credential">
                            <div className="band" style={{ background: suitColor(stock.did) }}>{stock.name}</div>
                            <div className="blank-fields">
                                {fields.map(field => (
                                    <label key={field.name}>{field.name}
                                        {field.type === 'boolean' ? (
                                            <input
                                                type="checkbox"
                                                checked={values[field.name] === 'true'}
                                                onChange={e => setValues(v => ({ ...v, [field.name]: String(e.target.checked) }))}
                                            />
                                        ) : (
                                            <input
                                                type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
                                                value={values[field.name] || ''}
                                                onChange={e => { setValues(v => ({ ...v, [field.name]: e.target.value })); setProblem(''); }}
                                            />
                                        )}
                                    </label>
                                ))}
                                {!fields.length && <p className="hint">This stock has no fields.</p>}
                                <label>Until
                                    <input type="date" value={until} onChange={e => setUntil(e.target.value)} />
                                </label>
                            </div>
                            <div className="issuer">
                                <div>
                                    <span className="hint">Issued by</span>
                                    <strong>{me.name}</strong>
                                </div>
                                <div className="seal-slot"><Crest did={me.did} size={40} /></div>
                            </div>
                        </div>
                        {problem && <p className="problem" role="alert">{problem}</p>}
                        <button className="gold deal" type="submit">Deal to {toName}</button>
                    </form>
                ) : (
                    <div className="welcome">
                        <h2>No card stock yet</h2>
                        <p>Design a card type, then deal it to yourself or a contact.</p>
                        <button className="gold" onClick={() => g.setLift({ kind: 'newStock' })}>New stock</button>
                    </div>
                )}
            </section>

            <Zone area="ledger" title="Dealt cards" hint={data.dealt.length ? `${data.dealt.length} issued` : 'Your ledger'}>
                <ul className="ledger">
                    {data.dealt.map(card => <LedgerRow key={card.did} card={card} />)}
                    {!data.dealt.length && <li className="soon">Nothing dealt yet</li>}
                </ul>
            </Zone>

            <Zone area="seat" title="Your seat" hint="In the dealer's chair">
                <div className="seat-row">
                    <Card className="small seated" label={`Dealing as ${me.name}`} onClick={() => g.setLift({ kind: 'id', name: me.name })}>
                        <IdentityFace id={me} />
                    </Card>
                    <button className="dealer-button on" onClick={() => g.setDealer(false)} title="Go back to your seat at the table">Player</button>
                </div>
            </Zone>

            <Zone area="ask" title="Ask a player" hint="The other side of a showdown">
                <div className="row wrap">
                    <button onClick={() => g.setLift({ kind: 'askSlip' })}>Write a request slip</button>
                    <button onClick={() => g.setLift({ kind: 'checkAnswer' })}>Check an answer</button>
                    <button onClick={() => g.setLift({ kind: 'writePermit' })}>Write a permission slip</button>
                </div>
            </Zone>
        </div>
    );
}

function Seat({ did, name, avatarUrl, selected, onPick }: { did: string; name: string; avatarUrl?: string; selected: boolean; onPick: () => void }) {
    return (
        <button className={`seat ${selected ? 'selected' : ''}`} onClick={onPick} aria-pressed={selected}>
            <Portrait did={did} avatarUrl={avatarUrl} size={46} />
            <span>{name}</span>
        </button>
    );
}

function LedgerRow({ card }: { card: CredCard }) {
    const g = useGame();
    const holder = card.vc.credentialSubject?.id || '';
    const mine = holder === g.data.me?.did;
    return (
        <li>
            <button className={card.revoked ? 'revoked' : ''} onClick={() => g.setLift({ kind: 'cred', did: card.did, dealt: true })}>
                <span className="dot" style={{ background: suitColor(card.schemaDid) }} />
                <span className="ledger-who">{mine ? 'You' : g.nameOf(holder) || shortDid(holder)}</span>
                <span className="ledger-suit">{card.suit}</span>
                <span className="ledger-when">{card.revoked ? 'Revoked' : day(card.vc.validFrom)}</span>
            </button>
        </li>
    );
}

const FIELD_TYPES = [
    { value: 'string', label: 'Text' },
    { value: 'number', label: 'Number' },
    { value: 'boolean', label: 'Yes or no' },
];

export function NewStockSlip() {
    const g = useGame();
    const [name, setName] = useState('');
    const [fields, setFields] = useState<Field[]>([{ name: '', type: 'string' }]);
    const [problem, setProblem] = useState('');

    function setField(index: number, change: Partial<Field>) {
        setFields(list => list.map((f, i) => i === index ? { ...f, ...change } : f));
        setProblem('');
    }

    async function print() {
        const title = name.trim();
        const used = fields.map(f => ({ ...f, name: f.name.trim() })).filter(f => f.name);
        if (!title) {
            setProblem('Name the card type.');
            return;
        }
        if (!used.length) {
            setProblem('Add at least one field.');
            return;
        }
        if (new Set(used.map(f => f.name)).size !== used.length) {
            setProblem('Two fields share a name.');
            return;
        }
        if (g.data.names && Object.values(g.data.names).includes(title)) {
            setProblem('That name is already in use. Try another.');
            return;
        }
        const schema = {
            $schema: 'http://json-schema.org/draft-07/schema#',
            title,
            type: 'object',
            properties: Object.fromEntries(used.map(f => [f.name, { type: f.type }])),
            required: used.filter(f => f.type !== 'boolean').map(f => f.name),
        };
        const did = await g.run('Printing new card stock…', async () => {
            const created = await g.km.createSchema(schema);
            await g.km.addAlias(title, created);
            return created;
        });
        if (did) g.setLift(null);
    }

    return (
        <form className="slip wide" onSubmit={e => { e.preventDefault(); print(); }}>
            <h2>New card stock</h2>
            <p>A card type you can deal from. Others can borrow it by its DID, so one design can serve everyone.</p>
            <label>Card type
                <input value={name} onChange={e => { setName(e.target.value); setProblem(''); }} placeholder="Membership" autoFocus />
            </label>
            <div className="field-list">
                {fields.map((field, i) => (
                    <div className="row" key={i}>
                        <input aria-label={`Field ${i + 1} name`} value={field.name} onChange={e => setField(i, { name: e.target.value })} placeholder={i === 0 ? 'level' : 'field name'} />
                        <select aria-label={`Field ${i + 1} type`} value={field.type} onChange={e => setField(i, { type: e.target.value })}>
                            {FIELD_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                        </select>
                        <button type="button" aria-label={`Remove field ${i + 1}`} onClick={() => setFields(list => list.filter((_, j) => j !== i))}>Remove</button>
                    </div>
                ))}
                <button type="button" className="ghost dark" onClick={() => setFields(list => [...list, { name: '', type: 'string' }])}>Add a field</button>
            </div>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Print stock</button>
            </div>
        </form>
    );
}

export function AddStockSlip({ did: given }: { did?: string }) {
    const g = useGame();
    const [name, setName] = useState('');
    const [did, setDid] = useState(given || '');
    const [problem, setProblem] = useState('');

    async function borrow() {
        const value = did.trim();
        if (!value.startsWith('did:')) {
            setProblem("Paste the card stock's DID.");
            return;
        }
        const ok = await g.run('Fetching the card stock…', async () => {
            const schema = await g.km.getSchema(value) as any;
            if (!schema?.properties) throw new Error("That DID isn't card stock.");
            const label = name.trim() || schema.title;
            if (!label) throw new Error('Give this stock a name.');
            await g.km.addAlias(label, value);
            return true;
        });
        if (ok) g.setLift(null);
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); borrow(); }}>
            <h2>Borrow card stock</h2>
            <p>Use a card type someone else designed. Cards you deal from it match theirs.</p>
            <label>Stock DID
                <input value={did} onChange={e => { setDid(e.target.value); setProblem(''); }} placeholder="did:cid:bagaaiera…" autoFocus />
            </label>
            <label>Your name for it
                <input value={name} onChange={e => setName(e.target.value)} placeholder="Leave empty to use its own title" />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Borrow</button>
            </div>
        </form>
    );
}

// Write a request slip: a Keymaster challenge.
export function AskSlip() {
    const g = useGame();
    const { data } = g;
    const [wanted, setWanted] = useState<string[]>([]);
    const [onlyMine, setOnlyMine] = useState(false);
    const [about, setAbout] = useState('');
    const [slip, setSlip] = useState('');

    async function write() {
        const challenge: Record<string, unknown> = {};
        if (about.trim()) challenge.description = about.trim();
        if (wanted.length) {
            challenge.credentials = wanted.map(schema => onlyMine ? { schema, issuers: [data.me!.did] } : { schema });
        }
        const did = await g.run('Writing the request slip…', () => g.km.createChallenge(challenge), false);
        if (did) setSlip(did);
    }

    if (slip) {
        return (
            <div className="slip">
                <h2>Request slip ready</h2>
                <p>Hand this to the other player. It's good for one hour. When they answer, use "Check an answer".</p>
                <code className="block">{slip}</code>
                <div className="row end">
                    <button onClick={() => g.setLift(null)}>Put down</button>
                    <button className="gold" onClick={() => g.copy(slip, 'Request slip')}>Copy slip</button>
                </div>
            </div>
        );
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); write(); }}>
            <h2>Write a request slip</h2>
            <p>Every answer shows who the player is. Tick the cards you also want to see.</p>
            <label>What it's for
                <input value={about} onChange={e => setAbout(e.target.value)} placeholder="Members' evening sign-in" />
            </label>
            <div className="ticks">
                <label className="tick"><input type="checkbox" checked disabled /> Who you are</label>
                {data.stock.map(s => (
                    <label className="tick" key={s.did}>
                        <input
                            type="checkbox"
                            checked={wanted.includes(s.did)}
                            onChange={e => setWanted(list => e.target.checked ? [...list, s.did] : list.filter(d => d !== s.did))}
                        />
                        <span className="dot" style={{ background: suitColor(s.did) }} /> A {s.name} card
                    </label>
                ))}
                {!data.stock.length && <p className="hint">Add card stock to ask for specific cards.</p>}
            </div>
            {wanted.length > 0 && (
                <label className="tick"><input type="checkbox" checked={onlyMine} onChange={e => setOnlyMine(e.target.checked)} /> Only cards I dealt</label>
            )}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Write slip</button>
            </div>
        </form>
    );
}

// Check an answer: verify a Keymaster response.
export function CheckAnswerSlip({ did: given }: { did?: string }) {
    const g = useGame();
    const [did, setDid] = useState(given || '');
    const [problem, setProblem] = useState('');
    const [result, setResult] = useState<any>(null);

    async function check() {
        const value = did.trim();
        if (!value.startsWith('did:')) {
            setProblem("Paste the answer's DID.");
            return;
        }
        const verified = await g.run('Checking the seals…', () => g.km.verifyResponse(value, { retries: 5 }), false);
        if (verified) setResult(verified);
    }

    if (result) {
        const who = result.responder || '';
        const cards: any[] = result.vps || [];
        return (
            <div className="slip wide">
                <div className="who">
                    <Portrait did={who} size={64} />
                    <div>
                        <h2>{g.nameOf(who) || 'A player you have no card for'}</h2>
                        <code title={who}>{shortDid(who)}</code>
                    </div>
                    <span className={`token ${result.match ? 'good' : 'bad'}`}>{result.fulfilled} of {result.requested} shown</span>
                </div>
                <p>{result.match ? 'Their identity checks out, and every card you asked for is here with a good seal.' : "Their identity checks out, but they didn't show everything you asked for."}</p>
                <div className="shown">
                    {cards.map((vc, i) => {
                        const schemaDid = vc.credentialSchema?.id || '';
                        const card: CredCard = {
                            did: vc.id || String(i), vc, schemaDid,
                            suit: g.nameOf(schemaDid) || 'Credential',
                            revoked: false, expired: false, unseen: false,
                        };
                        return (
                            <Card key={i} className="small" label={`${card.suit} card`} onClick={() => g.setLift({ kind: 'raw', title: card.suit, json: vc })}>
                                <CredentialFace card={card} issuerName={g.nameOf(vc.issuer)} />
                            </Card>
                        );
                    })}
                </div>
                <div className="row end">
                    {who && !g.nameOf(who) && <button onClick={() => g.setLift({ kind: 'newContact', did: who })}>Add a calling card</button>}
                    <button onClick={() => g.setLift(null)}>Put down</button>
                </div>
            </div>
        );
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); check(); }}>
            <h2>Check an answer</h2>
            <p>Paste the answer a player gave to your request slip.</p>
            <label>Answer DID
                <input value={did} onChange={e => { setDid(e.target.value); setProblem(''); }} placeholder="did:cid:bagaaiera…" autoFocus />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Check</button>
            </div>
        </form>
    );
}

const APP_NAME = /^[a-z][A-Za-z0-9]*$/;

// Write a permission slip: a Keymaster grant request, as an app would. The
// identity in the seat is the client asking; another identity signs it.
export function WritePermitSlip() {
    const g = useGame();
    const { data } = g;
    const me = data.me!;
    const [app, setApp] = useState('');
    const [name, setName] = useState('');
    const [actions, setActions] = useState('');
    const [until, setUntil] = useState('');
    const [registries, setRegistries] = useState<string[]>(
        data.registries.filter(r => r === 'hyperswarm' || r === 'local'));
    const [problem, setProblem] = useState('');
    const [slip, setSlip] = useState('');

    async function write() {
        const id = app.trim();
        const list = actions.split(',').map(a => a.trim()).filter(Boolean);
        if (!APP_NAME.test(id)) {
            setProblem('The app id starts with a lowercase letter and has only letters and digits, like photoApp.');
            return;
        }
        if (new Set(list).size !== list.length) {
            setProblem('An action is listed twice.');
            return;
        }
        if (!registries.length) {
            setProblem('Accept at least one registry.');
            return;
        }
        const request: Record<string, unknown> = { v: 1, registries };
        if (name.trim()) request.name = name.trim();
        if (list.length) request.actions = list;
        if (until) request.expiresAt = `${until}T23:59:59Z`;

        const did = await g.run('Writing the permission slip…', () => g.km.createAsset({ [`${id}GrantRequest`]: request }), false);
        if (did) setSlip(did);
    }

    if (slip) {
        const link = `archon://auth?grant=${slip}`;
        return (
            <div className="slip">
                <h2>Permission slip ready</h2>
                <p>Hand this to the player whose permission you want. You can't sign your own slip, so seat another identity to try it.</p>
                <code className="block">{slip}</code>
                <div className="row end wrap">
                    <button onClick={() => g.setLift(null)}>Put down</button>
                    <button onClick={() => g.copy(link, 'Link')}>Copy as link</button>
                    <button className="gold" onClick={() => g.copy(slip, 'Permission slip')}>Copy slip</button>
                </div>
            </div>
        );
    }

    return (
        <form className="slip wide" onSubmit={e => { e.preventDefault(); write(); }}>
            <h2>Write a permission slip</h2>
            <p>Ask a player to let an app act in their name. {me.name} is the one asking.</p>
            <div className="row top">
                <label>App id
                    <input value={app} onChange={e => { setApp(e.target.value); setProblem(''); }} placeholder="photoApp" autoFocus />
                </label>
                <label>Name shown to the player
                    <input value={name} onChange={e => setName(e.target.value)} placeholder="Photo app" />
                </label>
            </div>
            <label>Actions, separated by commas
                <input value={actions} onChange={e => { setActions(e.target.value); setProblem(''); }} placeholder="read albums, add photos, delete photos" />
            </label>
            <label>Until
                <input type="date" value={until} onChange={e => setUntil(e.target.value)} />
            </label>
            <div className="ticks">
                <span className="hint">Registries the permit may be written on</span>
                {data.registries.map(r => (
                    <label className="tick" key={r}>
                        <input
                            type="checkbox"
                            checked={registries.includes(r)}
                            onChange={e => { setRegistries(list => e.target.checked ? [...list, r] : list.filter(x => x !== r)); setProblem(''); }}
                        />
                        {r}
                    </label>
                ))}
            </div>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Write slip</button>
            </div>
        </form>
    );
}
