// The chips zone: a Lightning rack.
//
// Each identity can open a Lightning account at the node the table is at.
// The node holds the funds, not the wallet: the wallet only keeps the keys to
// that account, per node. So a rack belongs to one identity at one node, and
// moving the table shows a different rack.
import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { useGame } from './game';
import { shortDid } from './crest';
import { nodeName } from './wallet';

const sats = (n: number) => n.toLocaleString();

// Stacks by denomination: black 10,000, blue 1,000, red 100, white 1.
const STACKS = [
    { value: 10000, colour: '#2c2c2a', edge: '#e9e4d0' },
    { value: 1000, colour: '#3f6f9e', edge: '#e9e4d0' },
    { value: 100, colour: '#a32d2d', edge: '#e9e4d0' },
    { value: 1, colour: '#f1efe8', edge: '#8a8a80' },
];

function Stacks({ balance }: { balance: number }) {
    let left = balance;
    return (
        <div className="stacks" aria-hidden="true">
            {STACKS.map((stack, i) => {
                const last = i === STACKS.length - 1;
                const count = last ? Math.min(left, 99) : Math.floor(left / stack.value);
                left -= last ? 0 : count * stack.value;
                // A tall stack stands for many chips; the number is on the rack.
                const height = Math.min(10, count) * 5;
                return <span key={stack.value} className="stack" style={{ height, background: `repeating-linear-gradient(${stack.colour} 0 4px, ${stack.edge} 4px 5px)` }} />;
            })}
        </div>
    );
}

// What sits in the chips zone on the felt.
export default function ChipsZone() {
    const g = useGame();
    const { km, data } = g;
    const chips = data.chips;

    if (!chips) return <p className="soon">This node has no chip rack</p>;

    async function open() {
        if (!(await g.ask(`Open a chip rack for ${data.me!.name} at ${nodeName(g.node)}? Chips are real bitcoin, held by the node, not by your wallet: whoever runs the node keeps them for you, and they stay at this node.`, 'Open a rack'))) return;
        const ok = await g.run('Opening a rack…', () => km.addLightning());
        if (ok) g.note('Rack opened');
    }

    if (!chips.open) {
        return (
            <div className="chips">
                <p className="soon">No rack at this node yet</p>
                <button className="ghost" onClick={open}>Open a rack</button>
            </div>
        );
    }

    return (
        <div className="chips">
            <div className="row centre rack-row">
            <Stacks balance={chips.balance} />
            <button className="chip-token rack-total" onClick={() => g.setLift({ kind: 'rack' })} aria-label={`${sats(chips.balance)} sats. Open the rack`}>
                <strong className={sats(chips.balance).length > 6 ? 'long' : ''}>{sats(chips.balance)}</strong>
                <span>sats</span>
            </button>
            </div>
            <div className="row wrap centre">
                <button className="gold" onClick={() => g.setLift({ kind: 'addChips' })}>Add</button>
                <button onClick={() => g.setLift({ kind: 'payChips' })}>Pay</button>
                <button onClick={() => g.setLift({ kind: 'tip' })}>Tip</button>
            </div>
        </div>
    );
}

// The rack itself: where it is, tips on or off, and the ledger.
export function RackSlip() {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const chips = data.chips;
    const [ledger, setLedger] = useState<any[] | null>(null);
    const [problem, setProblem] = useState('');

    useEffect(() => {
        km.getLightningPayments().then(
            list => setLedger([...list].sort((a, b) => String(b.time).localeCompare(String(a.time)))),
            error => { setLedger([]); setProblem(String(error?.message || error)); },
        );
    }, [km, chips?.balance]);

    if (!chips?.open) return null;

    async function tips(on: boolean) {
        if (on && !(await g.ask(`Take tips? This writes a public payment address onto ${me.name}'s identity, so anyone who has the DID can send chips to this rack. It can be turned off later.`, 'Take tips'))) return;
        const ok = await g.run(on ? 'Putting out the tip jar…' : 'Taking the tip jar in…', () => on ? km.publishLightning() : km.unpublishLightning());
        if (ok) g.note(on ? 'Players can tip you now' : 'Tips are off');
    }

    async function close() {
        if (chips!.balance > 0) {
            g.note(`There are still ${sats(chips!.balance)} sats on this rack. Pay them out first.`, true);
            return;
        }
        if (!(await g.ask(`Close ${me.name}'s rack at ${nodeName(g.node)}? The wallet forgets the keys to it. This can't be undone.`, 'Close the rack'))) return;
        const ok = await g.run('Closing the rack…', async () => {
            if (chips!.tips) await km.unpublishLightning().catch(() => undefined);
            return km.removeLightning();
        });
        if (ok) g.setLift(null);
    }

    return (
        <div className="slip wide chip-slip">
            <div className="row">
                <h2>{me.name}'s rack</h2>
                <span className="hint">{sats(chips.balance)} sats</span>
            </div>
            <span className="hint">Held at {nodeName(g.node)}. The node keeps these chips for you; your wallet holds only the keys to the rack. At another node you'd see a different rack.</span>
            <label className="tick">
                <input type="checkbox" checked={chips.tips} onChange={e => tips(e.target.checked)} />
                Take tips (anyone with your DID can send chips to this rack)
            </label>
            <h3>Ledger</h3>
            {!ledger && <p className="hint">Reading the ledger…</p>}
            {problem && <p className="problem">{problem}</p>}
            {ledger && !ledger.length && !problem && <p>Nothing in or out yet.</p>}
            {ledger && ledger.length > 0 && (
                <ul className="ledger-list">
                    {ledger.slice(0, 40).map(entry => (
                        <li key={entry.paymentHash} className={entry.status}>
                            <span className={entry.amount < 0 ? 'out' : 'in'}>{entry.amount < 0 ? '−' : '+'}{sats(Math.abs(entry.amount))}</span>
                            <span>{entry.memo || (entry.amount < 0 ? 'Paid' : 'Received')}{entry.status === 'pending' ? ' · waiting' : entry.status === 'failed' ? ' · failed' : ''}</span>
                            <span className="hint">{entry.time ? new Date(entry.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''}</span>
                        </li>
                    ))}
                </ul>
            )}
            <div className="row wrap">
                <button className="danger" onClick={close}>Close the rack</button>
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// Add chips: an invoice anyone can pay into this rack.
export function AddChipsSlip() {
    const g = useGame();
    const { km } = g;
    const [amount, setAmount] = useState('');
    const [memo, setMemo] = useState('');
    const [invoice, setInvoice] = useState<{ paymentRequest: string; paymentHash: string; amount: number } | null>(null);
    const [paid, setPaid] = useState(false);
    const [problem, setProblem] = useState('');
    const canvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        if (invoice && canvas.current) {
            QRCode.toCanvas(canvas.current, `lightning:${invoice.paymentRequest}`.toUpperCase(), { width: 220, margin: 2 }).catch(() => undefined);
        }
    }, [invoice]);

    // Watch for the payment while the slip is open.
    useEffect(() => {
        if (!invoice || paid) return;
        const timer = setInterval(async () => {
            const status = await km.checkLightningPayment(invoice.paymentHash).catch(() => null);
            if (status?.paid) {
                setPaid(true);
                g.refresh();
            }
        }, 4000);
        return () => clearInterval(timer);
    }, [invoice, paid, km, g]);

    async function make() {
        const wanted = Math.floor(Number(amount));
        if (!wanted || wanted <= 0) return setProblem('Enter how many sats to add.');
        const made = await g.run('Writing the invoice…', () => km.createLightningInvoice(wanted, memo.trim() || undefined), false);
        if (made) setInvoice({ ...made, amount: wanted });
    }

    if (invoice) {
        return (
            <div className="slip chip-slip">
                <h2>{paid ? 'Chips added' : `Invoice for ${sats(invoice.amount)} sats`}</h2>
                {paid
                    ? <p>{sats(invoice.amount)} sats arrived on your rack.</p>
                    : <>
                        <canvas ref={canvas} className="qr" aria-label="Invoice as a QR code" />
                        <code className="invoice">{invoice.paymentRequest}</code>
                        <span className="hint">Pay this from any Lightning wallet. The rack updates by itself when it's paid.</span>
                    </>}
                <div className="row end">
                    {!paid && <button onClick={() => g.copy(invoice.paymentRequest, 'Invoice')}>Copy invoice</button>}
                    <button className={paid ? 'gold' : ''} onClick={() => g.setLift(null)}>{paid ? 'Done' : 'Put down'}</button>
                </div>
            </div>
        );
    }

    return (
        <form className="slip chip-slip" onSubmit={e => { e.preventDefault(); make(); }}>
            <h2>Add chips</h2>
            <p>Write an invoice for the amount you want. Whoever pays it, from any Lightning wallet, puts those chips on your rack.</p>
            <label>Amount in sats
                <input inputMode="numeric" value={amount} onChange={e => { setAmount(e.target.value.replace(/[^0-9]/g, '')); setProblem(''); }} placeholder="5000" autoFocus />
            </label>
            <label>Note (shown to the payer)
                <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="Chips for the table" />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Write invoice</button>
            </div>
        </form>
    );
}

// Pay an invoice. Nothing moves until it has been read back.
export function PayChipsSlip() {
    const g = useGame();
    const { km, data } = g;
    const [text, setText] = useState('');
    const [read, setRead] = useState<any | null>(null);
    const [problem, setProblem] = useState('');
    const balance = data.chips?.balance || 0;
    const bolt11 = text.trim().replace(/^lightning:/i, '');

    async function readBack() {
        if (!/^ln/i.test(bolt11)) return setProblem('Paste a Lightning invoice. It starts with "ln".');
        const decoded = await g.run('Reading the invoice…', () => km.decodeLightningInvoice(bolt11), false);
        if (decoded) setRead(decoded);
    }

    async function pay() {
        const done = await g.run('Pushing the chips across…', () => km.payLightningInvoice(bolt11));
        if (done) {
            g.note('Paid');
            g.setLift(null);
        }
    }

    // The invoice states its amount as text, such as "2100 sats".
    const asked = read ? parseInt(String(read.amount || '').replace(/[^0-9]/g, ''), 10) : NaN;
    const short = asked > balance;

    if (read) {
        return (
            <div className="slip chip-slip pay">
                <h2>Pay this invoice?</h2>
                <dl className="facts">
                    <dt>Amount</dt><dd><strong>{read.amount || 'Not stated on the invoice'}</strong></dd>
                    {read.description && <><dt>For</dt><dd>{read.description}</dd></>}
                    {read.expires && <><dt>Expires</dt><dd>{read.expires}</dd></>}
                    {read.network && <><dt>Network</dt><dd>{read.network}</dd></>}
                    <dt>On your rack</dt><dd>{sats(balance)} sats</dd>
                </dl>
                {short
                    ? <p className="problem">Your rack doesn't hold enough to pay this.</p>
                    : <p className="problem">A Lightning payment can't be taken back once it's sent.</p>}
                <div className="row end">
                    <button onClick={() => setRead(null)}>Back</button>
                    <button className="danger" disabled={short} onClick={pay}>Pay {read.amount || 'it'}</button>
                </div>
            </div>
        );
    }

    return (
        <form className="slip chip-slip pay" onSubmit={e => { e.preventDefault(); readBack(); }}>
            <h2>Pay</h2>
            <p>Paste an invoice. The table reads it back to you before anything moves.</p>
            <label>Invoice
                <textarea rows={4} value={text} onChange={e => { setText(e.target.value); setProblem(''); }} placeholder="lnbc…" autoFocus spellCheck={false} />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Read it back</button>
            </div>
        </form>
    );
}

// Tip a player: Keymaster's zap, to a DID that takes tips or a Lightning address.
export function TipSlip({ to: given }: { to?: string }) {
    const g = useGame();
    const { km, data } = g;
    const players = [
        ...data.contacts.map(c => ({ name: c.name, did: c.did, tips: c.tips })),
        ...data.ids.filter(id => !id.current && !id.away).map(id => ({ name: id.name, did: id.did, tips: id.tips })),
    ];
    const known = players.some(p => p.did === given);
    const [to, setTo] = useState(known ? given! : given ? 'other' : players.find(p => p.tips)?.did || 'other');
    const [extra, setExtra] = useState(known ? '' : given || '');
    const [amount, setAmount] = useState('');
    const [memo, setMemo] = useState('');
    const [sure, setSure] = useState(false);
    const [problem, setProblem] = useState('');
    const picked = players.find(p => p.did === to);
    const target = to === 'other' ? extra.trim() : to;
    const wanted = Math.floor(Number(amount));
    const who = picked?.name || (target.startsWith('did:') ? shortDid(target) : target);
    const balance = data.chips?.balance || 0;

    function check() {
        if (!target.startsWith('did:') && !/^[^@\s]+@[^@\s]+$/.test(target)) return setProblem("Choose a player, or enter a DID or a Lightning address like name@example.com.");
        if (!wanted || wanted <= 0) return setProblem('Enter how many sats to tip.');
        if (wanted > balance) return setProblem(`Your rack holds ${sats(balance)} sats.`);
        setSure(true);
    }

    async function tip() {
        const done = await g.run(`Tipping ${who}…`, () => km.zapLightning(target, wanted, memo.trim() || undefined));
        if (done) {
            g.note(`Tipped ${who} ${sats(wanted)} sats`);
            g.setLift(null);
        } else {
            setSure(false);
        }
    }

    if (sure) {
        return (
            <div className="slip chip-slip tip">
                <h2>Tip {who} {sats(wanted)} sats?</h2>
                {target.startsWith('did:') && <code>{target}</code>}
                {memo.trim() && <p>"{memo.trim()}"</p>}
                <p className="problem">A tip can't be taken back once it's sent.</p>
                <div className="row end">
                    <button onClick={() => setSure(false)}>Back</button>
                    <button className="danger" onClick={tip}>Tip {sats(wanted)} sats</button>
                </div>
            </div>
        );
    }

    return (
        <form className="slip chip-slip tip" onSubmit={e => { e.preventDefault(); check(); }}>
            <h2>Tip a player</h2>
            <label>To
                <select value={to} onChange={e => { setTo(e.target.value); setProblem(''); }}>
                    {players.map(p => <option key={p.did} value={p.did}>{p.name}{p.tips ? '' : " (doesn't take tips)"}</option>)}
                    <option value="other">Someone else…</option>
                </select>
            </label>
            {to === 'other' && (
                <input aria-label="DID or Lightning address" value={extra} onChange={e => { setExtra(e.target.value); setProblem(''); }} placeholder="did:cid:… or name@example.com" />
            )}
            {picked && !picked.tips && <p className="problem">{picked.name} hasn't turned on tips, so chips can't reach them this way. Ask them for an invoice and use Pay.</p>}
            <div className="row wrap">
                {[100, 1000, 5000].map(n => <button type="button" key={n} className={wanted === n ? 'gold' : ''} onClick={() => { setAmount(String(n)); setProblem(''); }}>{sats(n)}</button>)}
                <input aria-label="Amount in sats" inputMode="numeric" value={amount} onChange={e => { setAmount(e.target.value.replace(/[^0-9]/g, '')); setProblem(''); }} placeholder="Other amount" />
            </div>
            <label>Note
                <input value={memo} onChange={e => setMemo(e.target.value)} placeholder="Thanks for the card" />
            </label>
            <span className="hint">Your rack holds {sats(balance)} sats.</span>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Next</button>
            </div>
        </form>
    );
}
