// The mail slot: letters.
//
// A letter is a Keymaster Dmail: a vault sealed for its sender and the people
// it is addressed to, holding the message and any attachments. Sending posts a
// notice that the receivers' wallets find when they check the slot. Unlike an
// album card, a letter and what is clipped to it can only be read by them.
import { useEffect, useRef, useState } from 'react';
import { Buffer } from 'buffer';
import { AssetCard, Letter, useGame } from './game';
import { Portrait, when } from './cards';
import { shortDid } from './crest';
import { fetchData } from './wallet';
import { sleeveFiles } from './Album';
import { awaitsBallot } from './Votes';
import { changeWires, collectWires, homeOnly, relays, sendWire, Wire } from './wires';

export type Folder = 'inbox' | 'sent' | 'draft' | 'kept';

const FOLDER_NAME: Record<Folder, string> = { inbox: 'Inbox', sent: 'Sent', draft: 'Drafts', kept: 'Kept' };

export function folderOf(letter: Letter): Folder | null {
    if (letter.tags.includes('deleted')) return null;
    if (letter.tags.includes('archived')) return 'kept';
    if (letter.tags.includes('draft')) return 'draft';
    if (letter.tags.includes('inbox')) return 'inbox';
    if (letter.tags.includes('sent')) return 'sent';
    return null;
}

function size(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Envelope({ letter, folder }: { letter: Letter; folder: Folder }) {
    const g = useGame();
    const outgoing = folder === 'sent' || folder === 'draft';
    const who = outgoing
        ? `To ${letter.to.map(did => g.nameOf(did) || shortDid(did)).join(', ')}`
        : g.nameOf(letter.sender) || shortDid(letter.sender);
    const unread = letter.tags.includes('unread');
    const clipped = letter.attachments.length;
    return (
        <button
            className={`envelope ${unread ? 'unread' : ''}`}
            onClick={() => g.setLift({ kind: 'letter', did: letter.did })}
            aria-label={`${unread ? 'Unread letter' : 'Letter'}, ${who}, ${letter.subject}`}
        >
            <strong>{who}</strong>
            <span>{letter.subject}{clipped ? ` · ${clipped} clipped` : ''}</span>
        </button>
    );
}

// What sits in the mail zone on the felt.
export default function MailSlot() {
    const g = useGame();
    const { km, data } = g;
    const inbox = data.letters.filter(l => folderOf(l) === 'inbox');
    const wires = data.wires.filter(w => !w.sent);
    const stack = [
        ...inbox.map(letter => ({ date: letter.date, node: <Envelope key={letter.did} letter={letter} folder="inbox" /> })),
        ...wires.map(wire => ({ date: wire.date, node: <WireEnvelope key={wire.id} wire={wire} /> })),
    ].sort((a, b) => b.date.localeCompare(a.date));
    // Votes waiting for this identity's ballot sit on top of the stack.
    const due = data.votes.filter(v => !v.mine && awaitsBallot(v));
    stack.unshift(...due.map(vote => ({
        date: vote.deadline,
        node: (
            <button key={vote.did} className="envelope ballot-due unread" onClick={() => g.setLift({ kind: 'vote', did: vote.did })} aria-label={`Vote, ${vote.name}, your ballot is due`}>
                <strong>Vote: {vote.name}</strong>
                <span>From {g.nameOf(vote.owner) || shortDid(vote.owner)} · your ballot is due</span>
            </button>
        ),
    })));
    const fresh = inbox.filter(l => l.tags.includes('unread')).length + wires.filter(w => w.unread).length + due.length;
    const count = (folder: Folder) => data.letters.filter(l => folderOf(l) === folder).length
        + (folder === 'sent' ? data.wires.filter(w => w.sent).length : 0);

    async function check() {
        const before = inbox.length + data.hand.length;
        const ok = await g.run('Checking the slot…', async () => {
            await km.refreshNotices();
            if (data.me!.mailbox) await collectWires(km, data.me!.did, data.me!.mailbox);
            return true;
        });
        if (ok) g.note(before ? 'Checked the slot' : 'Checked. Letters land here; dealt cards land face down in your hand.');
    }

    return (
        <div className="mail">
            <div className="slot-mouth" aria-hidden="true" />
            <div className="stack-list shelf">
                {fresh > 0 && <span className="new-count">{fresh} new</span>}
                {stack.map(item => item.node)}
                {!stack.length && <p className="soon">No mail</p>}
            </div>
            <div className="row wrap centre">
                <button className="gold" onClick={() => g.setLift({ kind: 'write' })}>Letter</button>
                <button className="blue" onClick={() => g.setLift(data.me!.mailbox ? { kind: 'writeWire' } : { kind: 'mailbox' })}>Wire</button>
                <button onClick={check}>Check the slot</button>
            </div>
            <div className="row wrap centre">
                {(['sent', 'draft', 'kept'] as Folder[]).map(folder => (
                    <button key={folder} className="ghost small" onClick={() => g.setLift({ kind: 'folder', folder })}>
                        {FOLDER_NAME[folder]} {count(folder) || ''}
                    </button>
                ))}
            </div>
        </div>
    );
}

export function FolderSlip({ folder }: { folder: Folder }) {
    const g = useGame();
    const letters = g.data.letters.filter(l => folderOf(l) === folder);
    const wires = folder === 'sent' ? g.data.wires.filter(w => w.sent) : [];
    return (
        <div className="slip">
            <h2>{FOLDER_NAME[folder]}</h2>
            <div className="stack-list tall">
                {letters.map(letter => <Envelope key={letter.did} letter={letter} folder={folder} />)}
                {wires.map(wire => <WireEnvelope key={wire.id} wire={wire} />)}
                {!letters.length && !wires.length && <p>Nothing here.</p>}
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// A letter taken out of its envelope.
export function LetterSlip({ did }: { did: string }) {
    const g = useGame();
    const { km, data } = g;
    const letter = data.letters.find(l => l.did === did);
    const opened = useRef(false);
    if (!letter) return null;
    const folder = folderOf(letter);
    const mine = letter.sender === data.me!.did;
    const senderName = mine ? 'You' : g.nameOf(letter.sender) || 'Unknown player';

    // Opening an unread letter breaks its seal: the unread tag comes off.
    if (letter.tags.includes('unread') && !opened.current) {
        opened.current = true;
        km.fileDmail(did, letter.tags.filter(tag => tag !== 'unread')).then(() => g.refresh(), () => undefined);
    }

    async function file(tags: string[], label: string, done: string) {
        const ok = await g.run(label, () => km.fileDmail(did, tags));
        if (ok) {
            g.note(done);
            g.setLift(null);
        }
    }

    async function bytesOf(name: string): Promise<File | null> {
        const bytes = await km.getDmailAttachment(did, name);
        const type = letter!.attachments.find(a => a.name === name)?.type || 'application/octet-stream';
        return bytes ? new File([new Uint8Array(bytes)], name, { type }) : null;
    }

    async function save(name: string) {
        const picked = await g.run('Unclipping…', () => bytesOf(name), false);
        if (!picked) return;
        const url = URL.createObjectURL(picked);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    async function sleeve() {
        if (!(await g.ask("Sleeve what's clipped to this letter in your album? The letter is sealed, but album cards aren't: anyone with a card's DID can read it.", 'Sleeve them'))) return;
        const files = await g.run('Unclipping…', async () => {
            const all = await Promise.all(letter!.attachments.map(a => bytesOf(a.name)));
            return all.filter(Boolean) as File[];
        }, false);
        if (files?.length && await sleeveFiles(g, files)) g.setLift({ kind: 'album' });
    }

    async function send() {
        const notice = await g.run('Sealing and sending…', () => km.sendDmail(did));
        if (notice) {
            g.note('Letter sent');
            g.setLift(null);
        }
    }

    async function discard() {
        if (await g.ask('Discard this letter? It leaves your wallet. Others it was sent to keep their copy.', 'Discard')) {
            const ok = await g.run('Discarding…', () => km.removeDmail(did));
            if (ok) g.setLift(null);
        }
    }

    return (
        <div className="slip wide letter">
            <div className="who">
                <Portrait did={letter.sender} size={48} />
                <div>
                    <h2>{letter.subject}</h2>
                    <span className="hint">
                        From {senderName} to {letter.to.map(d => d === data.me!.did ? 'you' : g.nameOf(d) || shortDid(d)).join(', ')} · {when(letter.date)}
                    </span>
                </div>
            </div>
            <p className="letter-body">{letter.body}</p>
            {letter.attachments.length > 0 && (
                <div className="clipped">
                    {letter.attachments.map(a => (
                        <button key={a.name} className="clip" onClick={() => save(a.name)} title="Save a copy">
                            <strong>{a.name}</strong>
                            <span>{size(a.bytes)}</span>
                        </button>
                    ))}
                </div>
            )}
            <span className="hint">Sealed: only the sender and the people it's addressed to can read this letter and what's clipped to it.</span>
            <div className="row wrap">
                {folder === 'draft' && <button className="gold" onClick={send}>Seal and send</button>}
                {folder === 'draft' && <button onClick={() => g.setLift({ kind: 'write', draft: did })}>Rewrite</button>}
                {folder !== 'draft' && !mine && <button className="gold" onClick={() => g.setLift({ kind: 'write', to: [letter.sender], reply: did })}>Reply</button>}
                {letter.attachments.length > 0 && <button onClick={sleeve}>Sleeve in album</button>}
                {folder === 'inbox' && <button onClick={() => file(['archived'], 'Putting it away…', 'Kept')}>Keep</button>}
                {folder === 'kept' && <button onClick={() => file([mine ? 'sent' : 'inbox'], 'Taking it out…', 'Back in the stack')}>Take out</button>}
                <button onClick={() => g.copy(did, 'Letter DID')}>Copy DID</button>
                <button className="danger" onClick={discard}>Discard</button>
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// What an album card becomes when it is clipped to a letter: its bytes.
export async function cardFile(card: AssetCard): Promise<File> {
    if (card.file) {
        const bytes = await fetchData(card.file.cid);
        if (!bytes) throw new Error(`Couldn't fetch ${card.name}.`);
        return new File([new Uint8Array(bytes)], card.file.filename, { type: card.file.type });
    }
    if (card.kind === 'note') {
        return new File([`${card.data.note.title}\n\n${card.data.note.text}`], `${card.name}.txt`, { type: 'text/plain' });
    }
    return new File([JSON.stringify(card.data, null, 2)], `${card.name}.json`, { type: 'application/json' });
}

// Write a letter, a reply, or rewrite a draft.
export function WriteSlip({ to: given, reply, draft }: { to?: string[]; reply?: string; draft?: string }) {
    const g = useGame();
    const { km, data } = g;
    const replied = data.letters.find(l => l.did === reply);
    const existing = data.letters.find(l => l.did === draft);
    const [to, setTo] = useState<string[]>(existing?.to || given || []);
    const [subject, setSubject] = useState(existing?.subject || (replied ? `Re: ${replied.subject.replace(/^Re: /, '')}` : ''));
    const [body, setBody] = useState(existing?.body || '');
    const [files, setFiles] = useState<File[]>([]);
    const [cards, setCards] = useState<string[]>([]);
    const [extra, setExtra] = useState('');
    const [problem, setProblem] = useState('');
    const picker = useRef<HTMLInputElement>(null);

    const players = [
        ...data.contacts.map(c => ({ name: c.name, did: c.did })),
        ...data.ids.filter(id => !id.current && !id.away).map(id => ({ name: id.name, did: id.did })),
    ];
    const strangers = to.filter(did => !players.some(p => p.did === did));
    const album = data.assets.filter(a => !a.away);

    function toggle(list: string[], value: string, on: boolean): string[] {
        return on ? [...new Set([...list, value])] : list.filter(v => v !== value);
    }

    function addStranger() {
        const did = extra.trim();
        if (!did.startsWith('did:')) {
            setProblem("Paste the person's DID.");
            return;
        }
        setTo(list => toggle(list, did, true));
        setExtra('');
    }

    async function write(send: boolean) {
        if (!to.length) {
            setProblem('Choose who the letter is for.');
            return;
        }
        if (!subject.trim() || !body.trim()) {
            setProblem('A letter needs a subject and a message.');
            return;
        }
        const message = { to, cc: [], subject: subject.trim(), body, ...(reply ? { reference: reply } : {}) };
        const sent = await g.run(send ? 'Sealing and sending…' : 'Saving the draft…', async () => {
            let did = draft;
            if (did) await km.updateDmail(did, message);
            else did = await km.createDmail(message);
            const clipped = [
                ...files,
                ...await Promise.all(album.filter(a => cards.includes(a.did)).map(cardFile)),
            ];
            for (const file of clipped) {
                await km.addDmailAttachment(did, file.name, Buffer.from(await file.arrayBuffer()));
            }
            if (send && !(await km.sendDmail(did))) throw new Error("The letter was saved as a draft but couldn't be sent.");
            return true;
        });
        if (sent) {
            g.note(send ? 'Letter sent' : 'Draft saved');
            g.setLift(null);
        }
    }

    return (
        <form className="slip wide" onSubmit={e => { e.preventDefault(); write(true); }}>
            <h2>{draft ? 'Rewrite the letter' : reply ? 'Write a reply' : 'Write a letter'}</h2>
            <div className="ticks">
                <span className="hint">To</span>
                <div className="tick-grid">
                    {players.map(p => (
                        <label className="tick" key={p.did}>
                            <input type="checkbox" checked={to.includes(p.did)} onChange={e => { setTo(list => toggle(list, p.did, e.target.checked)); setProblem(''); }} />
                            {p.name}
                        </label>
                    ))}
                    {strangers.map(did => (
                        <label className="tick" key={did}>
                            <input type="checkbox" checked onChange={() => setTo(list => toggle(list, did, false))} />
                            <code title={did}>{shortDid(did)}</code>
                        </label>
                    ))}
                </div>
                {data.bundles.length > 0 && (
                    <div className="row wrap">
                        {data.bundles.map(b => (
                            <button key={b.did} type="button" className="quiet left" onClick={() => setTo(list => [...new Set([...list, ...b.members.filter(m => m !== data.me!.did)])])}>
                                Everyone in {b.name}
                            </button>
                        ))}
                    </div>
                )}
                <div className="row">
                    <input aria-label="Someone not in your address book" value={extra} onChange={e => { setExtra(e.target.value); setProblem(''); }} placeholder="did:cid:bagaaiera…" />
                    <button type="button" onClick={addStranger}>Add</button>
                </div>
            </div>
            <label>Subject
                <input value={subject} onChange={e => { setSubject(e.target.value); setProblem(''); }} placeholder="Photos from today" />
            </label>
            <label>Message
                <textarea rows={5} value={body} onChange={e => { setBody(e.target.value); setProblem(''); }} placeholder="Here are the two I mentioned." />
            </label>
            {existing && existing.attachments.length > 0 && (
                <span className="hint">Already clipped: {existing.attachments.map(a => a.name).join(', ')}</span>
            )}
            <div className="row wrap">
                <button type="button" onClick={() => picker.current?.click()}>Clip files</button>
                {files.map(file => (
                    <button type="button" key={file.name} className="quiet left" title="Unclip" onClick={() => setFiles(list => list.filter(f => f !== file))}>
                        {file.name} ×
                    </button>
                ))}
            </div>
            <input ref={picker} type="file" multiple hidden onChange={e => {
                const picked = Array.from(e.target.files || []);
                setFiles(list => [...list, ...picked.filter(p => !list.some(f => f.name === p.name))]);
                e.target.value = '';
            }} />
            {album.length > 0 && (
                <details className="clip-cards">
                    <summary>Clip album cards{cards.length ? ` (${cards.length})` : ''}</summary>
                    <div className="tick-grid">
                        {album.map(card => (
                            <label className="tick" key={card.did}>
                                <input type="checkbox" checked={cards.includes(card.did)} onChange={e => setCards(list => toggle(list, card.did, e.target.checked))} />
                                {card.name}
                            </label>
                        ))}
                    </div>
                </details>
            )}
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button type="button" onClick={() => write(false)}>Save draft</button>
                <button className="gold" type="submit">Seal and send</button>
            </div>
        </form>
    );
}

function WireEnvelope({ wire }: { wire: Wire }) {
    const g = useGame();
    const other = wire.sent ? wire.to[0] : wire.from;
    const who = `${wire.sent ? 'To ' : ''}${g.nameOf(other) || (other ? shortDid(other) : 'Unknown sender')}`;
    return (
        <button
            className={`envelope wire ${wire.unread ? 'unread' : ''}`}
            onClick={() => g.setLift({ kind: 'wire', id: wire.id })}
            aria-label={`${wire.unread ? 'Unread wire' : 'Wire'}, ${who}, ${wire.text}`}
        >
            <strong>{who}</strong>
            <span>{wire.text || 'A wire this table can\'t read'}</span>
        </button>
    );
}

// A wire taken off the stack.
export function WireSlip({ id }: { id: string }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const wire = data.wires.find(w => w.id === id);
    const opened = useRef(false);
    if (!wire) return null;
    const other = wire.sent ? wire.to[0] : wire.from;

    if (wire.unread && !opened.current) {
        opened.current = true;
        changeWires(km, me.did, wires => wires.map(w => w.id === id ? { ...w, unread: false } : w)).then(() => g.refresh(), () => undefined);
    }

    async function takeCard() {
        const taken = await g.run('Taking the card…', () => km.acceptCredentialDidComm(wire!.message));
        if (taken) {
            g.note('The card is face down in your hand');
            g.setLift(null);
        } else if (taken === false) {
            g.note("That card can't be taken: it isn't one this wallet can check.", true);
        }
    }

    async function discard() {
        if (await g.ask('Discard this wire? The table holds the only copy.', 'Discard')) {
            const ok = await g.run('Discarding…', async () => {
                await changeWires(km, me.did, wires => wires.filter(w => w.id !== id));
                return true;
            });
            if (ok) g.setLift(null);
        }
    }

    return (
        <div className="slip wide letter wire-slip">
            <div className="who">
                {other && <Portrait did={other} size={48} />}
                <div>
                    <h2>Wire</h2>
                    <span className="hint">
                        {wire.sent ? `From you to ${g.nameOf(other) || shortDid(other)}` : `From ${g.nameOf(other) || (other ? shortDid(other) : 'an unknown sender')} to you`} · {when(wire.date)}
                    </span>
                </div>
            </div>
            <p className="letter-body">{wire.text || 'This is a kind of wire the table doesn\'t read yet. "Raw data" shows what it carries.'}</p>
            {!wire.sent && wire.unsigned && <p className="problem">The sender of this wire isn't proven. Treat the name on it as a claim.</p>}
            {!wire.sent && other && !g.nameOf(other) && <span className="hint">Sender: <code>{other}</code></span>}
            <div className="row wrap">
                {!wire.sent && other && wire.kind === 'message' && <button className="blue" onClick={() => g.setLift({ kind: 'writeWire', to: other })}>Reply</button>}
                {wire.kind === 'card' && !wire.sent && <button className="gold" onClick={takeCard}>Take the card</button>}
                {!wire.sent && other && !g.nameOf(other) && <button onClick={() => g.setLift({ kind: 'newContact', did: other })}>Add a calling card</button>}
                <button onClick={() => g.setLift({ kind: 'raw', title: 'Wire', json: wire.message })}>Raw data</button>
                <button className="danger" onClick={discard}>Discard</button>
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// Write a wire: one person, plain text.
export function WriteWireSlip({ to: given }: { to?: string }) {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const players = [
        ...data.contacts.map(c => ({ name: c.name, did: c.did, mailbox: c.mailbox })),
        ...data.ids.filter(id => !id.current && !id.away).map(id => ({ name: id.name, did: id.did, mailbox: id.mailbox })),
    ];
    const known = players.some(p => p.did === given);
    const [to, setTo] = useState(known ? given! : given ? 'other' : players.find(p => p.mailbox)?.did || 'other');
    const [extra, setExtra] = useState(known ? '' : given || '');
    const [text, setText] = useState('');
    const [problem, setProblem] = useState('');
    const picked = players.find(p => p.did === to);

    async function send() {
        const did = to === 'other' ? extra.trim() : to;
        if (!did.startsWith('did:')) return setProblem("Choose who the wire is for, or paste their DID.");
        if (!text.trim()) return setProblem('A wire needs a message.');
        const sent = await g.run('Sending the wire…', async () => {
            try {
                await sendWire(km, me.did, did, text);
            } catch (error: any) {
                const said = String(error?.message || error);
                if (/no DIDCommMessaging endpoint|key agreement|keyAgreement/i.test(said)) {
                    throw new Error(`${g.nameOf(did) || 'That player'} hasn't put up a mailbox, so a wire can't reach them. Send a letter instead.`);
                }
                throw error;
            }
            return true;
        });
        if (sent) {
            g.note('Wire sent');
            g.setLift(null);
        }
    }

    return (
        <form className="slip wide wire-slip" onSubmit={e => { e.preventDefault(); send(); }}>
            <h2>Send a wire</h2>
            <label>To
                <select value={to} onChange={e => { setTo(e.target.value); setProblem(''); }}>
                    {players.map(p => <option key={p.did} value={p.did}>{p.name}{p.mailbox ? '' : ' (no mailbox)'}</option>)}
                    <option value="other">Someone else…</option>
                </select>
            </label>
            {to === 'other' && (
                <input aria-label="Their DID" value={extra} onChange={e => { setExtra(e.target.value); setProblem(''); }} placeholder="did:cid:bagaaiera…" />
            )}
            {picked && !picked.mailbox && <p className="problem">{picked.name} hasn't put up a mailbox. Send a letter instead.</p>}
            <label>Message
                <textarea rows={4} value={text} onChange={e => { setText(e.target.value); setProblem(''); }} placeholder="Are you at the table?" autoFocus />
            </label>
            <span className="hint">A wire is sealed for one person and goes straight to their mailbox. It's quick and nothing is written to a registry, but it carries text only. For pictures and files, send a letter.</span>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="blue" type="submit">Send wire</button>
            </div>
        </form>
    );
}

// Put up, or take down, the seated identity's mailbox.
export function MailboxSlip() {
    const g = useGame();
    const { km, data } = g;
    const me = data.me!;
    const [offered, setOffered] = useState<{ node: string; address: string }[] | null>(null);
    const [address, setAddress] = useState('');

    useEffect(() => {
        relays().then(found => {
            setOffered(found);
            setAddress((found.find(r => !homeOnly(r.address) && r.address !== me.mailbox) || found[0])?.address || '');
        });
    }, [me.mailbox]);

    async function putUp() {
        const ok = await g.run(me.mailbox ? 'Moving the mailbox…' : 'Putting up the mailbox…', () => km.publishDidComm(address));
        if (ok) {
            g.note(me.mailbox ? 'Mailbox moved' : 'Mailbox is up. Players can wire you now.');
            g.setLift(null);
        }
    }

    async function takeDown() {
        if (await g.ask('Take the mailbox down? Wires can no longer reach you, and you can no longer send them. Wires you kept stay on the table.', 'Take it down')) {
            const ok = await g.run('Taking the mailbox down…', () => km.unpublishDidComm());
            if (ok) g.setLift(null);
        }
    }

    const others = (offered || []).filter(r => r.address !== me.mailbox);

    if (me.mailbox) {
        return (
            <div className="slip wire-slip">
                <h2>{me.name}'s mailbox</h2>
                <p>Wires for {me.name} arrive at:</p>
                <code>{me.mailbox}</code>
                {homeOnly(me.mailbox) && <p className="problem">This relay is on your own network. Only players seated at the same node can wire you; everyone else's wires are refused.</p>}
                {others.length > 0 && (
                    <div className="ticks">
                        <span className="hint">Move it to</span>
                        {others.map(relay => (
                            <label className="tick" key={relay.address}>
                                <input type="radio" name="relay" checked={address === relay.address} onChange={() => setAddress(relay.address)} />
                                {relay.node}{homeOnly(relay.address) ? ', your network only' : ''}
                            </label>
                        ))}
                    </div>
                )}
                <div className="row end">
                    <button className="danger" onClick={takeDown}>Take it down</button>
                    {others.length > 0 && <button className="blue" disabled={!others.some(r => r.address === address)} onClick={putUp}>Move mailbox</button>}
                    <button onClick={() => g.setLift(null)}>Put down</button>
                </div>
            </div>
        );
    }

    return (
        <div className="slip wire-slip">
            <h2>Put up a mailbox</h2>
            <p>Wires are quick, sealed messages that go straight to a player's mailbox. To send or receive them, {me.name} needs a mailbox at a relay.</p>
            {offered === null && <p className="hint">Looking for relays…</p>}
            {offered?.length === 0 && <p className="problem">None of the nodes this table has sat at offers a relay.</p>}
            {offered && offered.length > 0 && (
                <div className="ticks">
                    <span className="hint">Relay</span>
                    {offered.map(relay => (
                        <label className="tick" key={relay.address}>
                            <input type="radio" name="relay" checked={address === relay.address} onChange={() => setAddress(relay.address)} />
                            {relay.node}{homeOnly(relay.address) ? ', your network only' : ''}
                        </label>
                    ))}
                </div>
            )}
            <p className="problem">This writes the relay's address and a message key onto {me.name}'s identity, where anyone who has the DID can see them. It can be taken down later.</p>
            <div className="row end">
                <button onClick={() => g.setLift(null)}>Cancel</button>
                <button className="blue" disabled={!address} onClick={putUp}>Put up mailbox</button>
            </div>
        </div>
    );
}
