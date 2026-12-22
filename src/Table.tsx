// The felt as the player sees it: address book, shoe, identities, the
// showdown, your hand and your seat.
import { ReactNode, useRef, useState } from 'react';
import { Buffer } from 'buffer';
import { GAMES, useGame, Bundle, Contact } from './game';
import {
    CallingCard, Card, CardBack, CredentialBack, CredentialFace, Flip, IdentityBack, IdentityFace, Portrait, dropProps,
} from './cards';
import { shortDid, suitColor } from './crest';
import { knownNodes, nodeName } from './wallet';
import Dealer, { AddStockSlip, AskSlip, CheckAnswerSlip, NewStockSlip, WritePermitSlip } from './Dealer';
import Album, { AssetSlip, HandedSlip, NoteSlip, sleeveFiles } from './Album';
import MailSlot, { FolderSlip, LetterSlip, MailboxSlip, WireSlip, WriteSlip, WriteWireSlip } from './Mail';
import { loadWires, saveWires } from './wires';
import VaultZone, { BoxItemSlip, BoxTable, LoginSlip, NewBoxSlip, SafeSlip } from './Vault';
import CardRoomTable, { CheckRankSlip, DeckCardSlip, JoinRoomSlip, OpenRoomSlip, PlaceGroupSlip, RoomGroupSlip, RoomSetupSlip, RoomSeatSlip, SeatInSlip } from './CardRoom';
import MemeplexTable, { FollowSlip, PubSlip, WritePubSlip } from './MemeplexTable';
import { CallVoteSlip, VoteSlip, Votes } from './Votes';
import ChipsZone, { AddChipsSlip, PayChipsSlip, RackSlip, TipSlip } from './Chips';
import Showdown, { PermitSlip, Permits } from './Showdown';
import { HoldingBar, PhoneNav, usePhone } from './phone';
import LibraryTable, { LibItemSlip } from './Library';
import { BookSlip, WorkshopSlip } from './Catalogue';

export function Zone({ area, title, hint, children, closed, extra }: {
    area: string; title: string; hint?: string; children?: ReactNode; closed?: boolean; extra?: Record<string, unknown>;
}) {
    return (
        <section className={`zone ${closed ? 'closed' : ''}`} style={{ gridArea: area }} aria-label={title} {...extra}>
            <header><h2>{title}</h2>{hint && <span>{hint}</span>}</header>
            <div className="zone-body">{closed ? <p className="soon">Not open yet</p> : children}</div>
        </section>
    );
}

export default function Table() {
    const g = useGame();
    const { data, dealer, loading } = g;
    const phone = usePhone();

    return (
        <div className={`room ${phone ? 'phone' : ''}`}>
            <div className="rail">
                <div className={`felt ${dealer && g.play === 'wallet' ? 'dealer' : 'player'}`}>
                    {loading ? <p className="felt-note">Setting the table…</p> : g.play === 'memeplex' ? <MemeplexTable /> : g.play === 'room' ? <CardRoomTable /> : g.play === 'library' ? <LibraryTable /> : dealer ? <Dealer /> : <PlayerSide />}
                    <div className="game-plate" role="tablist" aria-label="Game">
                        {GAMES.map(game => (
                            <button key={game.id} role="tab" aria-selected={g.play === game.id} className={g.play === game.id ? 'on' : ''} onClick={() => g.setPlay(game.id)}>{game.name}</button>
                        ))}
                    </div>
                    <button className="node-plate" onClick={() => g.setLift({ kind: 'node' })} aria-label={`This table is at ${nodeName(g.node)}. Move to another node`}>
                        {nodeName(g.node)}
                    </button>
                </div>
            </div>
            <HoldingBar />
            {phone && !loading && <PhoneNav game={g.play === 'wallet' && dealer ? 'dealer' : g.play} />}
            <Lifted />
        </div>
    );
}

function PlayerSide() {
    const g = useGame();
    const { data, km } = g;
    const others = data.ids.filter(id => !id.current);
    const filePicker = useRef<HTMLInputElement>(null);

    function takeSeat(name: string) {
        g.run(`Seating ${name}…`, () => km.setCurrentId(name));
    }

    function dropOnContact(target: Contact, did: string) {
        if (did !== target.did) g.setLift({ kind: 'newBundle', members: [target.did, did] });
    }

    function dropOnBundle(bundle: Bundle, did: string) {
        g.run('Adding to the bundle…', () => km.addGroupMember(bundle.did, did));
    }

    return (
        <div className="grid player-grid">
            <Zone area="book" title="Books" hint="Your album and the people you know">
                <div className="stack-list shelf">
                    {data.me && (
                        <button className={`album-spine ${g.album ? 'open' : ''}`} aria-pressed={!!g.album} onClick={() => g.album ? g.closeAlbum() : g.setLift({ kind: 'album' })}>
                            <strong>Album</strong>
                            <span>{data.assets.length} {data.assets.length === 1 ? 'card' : 'cards'}</span>
                        </button>
                    )}
                    {data.bundles.map(bundle => (
                        <div
                            key={bundle.did}
                            className="bundle"
                            role="button"
                            tabIndex={0}
                            aria-label={`${bundle.name}, bundle of ${bundle.members.length}`}
                            onClick={() => g.setLift({ kind: 'bundle', did: bundle.did })}
                            onKeyDown={e => e.key === 'Enter' && g.setLift({ kind: 'bundle', did: bundle.did })}
                            {...dropProps(['contact'], (_, did) => dropOnBundle(bundle, did))}
                        >
                            <span className="band-strap" />
                            <strong>{bundle.name}</strong>
                            <span>{bundle.members.length} {bundle.members.length === 1 ? 'member' : 'members'}</span>
                        </div>
                    ))}
                    {data.contacts.map(contact => (
                        <CallingCard
                            key={contact.name}
                            contact={contact}
                            onClick={() => g.setLift({ kind: 'contact', name: contact.name })}
                            onDropCard={(_, did) => dropOnContact(contact, did)}
                        />
                    ))}
                    {data.me && <button className="ghost" onClick={() => g.setLift({ kind: 'newContact' })}>Add a calling card</button>}
                </div>
            </Zone>

            <Zone area="shoe" title="Dealer's shoe" hint="Make something new">
                <div className="shoe">
                    <Card className="deck" label="Draw a new identity" onClick={() => g.setLift({ kind: 'newId' })}>
                        <CardBack />
                    </Card>
                    <button onClick={() => g.setLift({ kind: 'newId' })}>Draw an identity</button>
                    {data.me && <button onClick={() => g.setLift({ kind: 'note' })}>Write a note</button>}
                    {data.me && <button onClick={() => g.setLift({ kind: 'callVote' })}>Call a vote</button>}
                    {data.me && <button onClick={() => filePicker.current?.click()}>Add pictures or files</button>}
                    <input ref={filePicker} type="file" multiple hidden onChange={async e => {
                        const made = await sleeveFiles(g, e.target.files);
                        e.target.value = '';
                        if (made) g.setLift({ kind: 'album' });
                    }} />
                </div>
            </Zone>

            <Zone
                area="mail"
                title="Mail slot"
                hint="Letters and wires"
                extra={data.me ? dropProps(['contact'], (_, did) => g.setLift({ kind: 'write', to: [did] })) : undefined}
            >
                {data.me ? <MailSlot /> : <p className="soon">No one is seated</p>}
            </Zone>

            <Zone area="ids" title="Identities" hint={others.length ? 'Tap one, or drag it to your seat' : undefined}>
                <div className="pile">
                    {others.map(id => (
                        <Card
                            key={id.name}
                            className="small"
                            label={`Identity ${id.name}`}
                            onClick={() => g.setLift({ kind: 'id', name: id.name })}
                            drag={{ type: 'id', value: id.name }}
                        >
                            <IdentityFace id={id} />
                        </Card>
                    ))}
                    {!others.length && <p className="soon">{data.me ? 'Your other identities rest here' : 'No identities yet'}</p>}
                </div>
            </Zone>

            {g.album && <Album key={g.album.page || 'album'} page={g.album.page} />}
            {g.box && <BoxTable key={g.box} did={g.box} />}

            <section className="zone showdown" hidden={!!g.album || !!g.box} style={{ gridArea: 'show' }} aria-label="Showdown">
                {data.me ? <><Showdown /><Votes /><Permits /></> : (
                    <div className="welcome">
                        <h2>Welcome to the table</h2>
                        <p>Draw your first identity from the shoe to take a seat.</p>
                        <button className="gold" onClick={() => g.setLift({ kind: 'newId' })}>Draw an identity</button>
                    </div>
                )}
            </section>

            <Zone
                area="chips"
                title="Chips"
                hint="Lightning"
                extra={data.chips?.open ? dropProps(['contact'], (_, did) => g.setLift({ kind: 'tip', to: did })) : undefined}
            >
                {data.me ? <ChipsZone /> : <p className="soon">No one is seated</p>}
            </Zone>
            <Zone area="vault" title="Vault" hint="The safe and strongboxes">
                {data.me ? <VaultZone /> : <p className="soon">No one is seated</p>}
            </Zone>

            {!g.album && !g.box && (
                <Zone area="hand" title="Your hand" hint={data.hand.length ? `${data.hand.length} held` : 'Held credentials'}>
                    <Hand />
                </Zone>
            )}

            <Zone
                area="seat"
                title="Your seat"
                extra={dropProps(['id'], (_, name) => takeSeat(name))}
            >
                {data.me ? (
                    <div className="seat-row">
                        <Card className="small seated" label={`Seated as ${data.me.name}`} onClick={() => g.setLift({ kind: 'id', name: data.me!.name })}>
                            <IdentityFace id={data.me} />
                        </Card>
                        <button className="dealer-button" onClick={() => g.setDealer(true)} title="Take the dealer's chair">Dealer</button>
                    </div>
                ) : <p className="soon">Empty chair</p>}
            </Zone>
        </div>
    );
}

function Hand() {
    const g = useGame();
    const cards = g.data.hand;
    if (!cards.length) {
        return <p className="soon">No cards yet. Have a dealer deal you one, or take the dealer's chair and deal to yourself.</p>;
    }
    const spread = Math.min(8, 44 / cards.length);
    return (
        <div className="fan">
            {cards.map((card, i) => {
                const turn = (i - (cards.length - 1) / 2) * spread;
                const style = { transform: `rotate(${turn}deg) translateY(${Math.abs(turn) * 1.4}px)`, zIndex: i };
                if (g.committed.includes(card.did)) {
                    return <div key={card.did} className="card small in-fan missing" style={style} aria-label={`${card.suit} card, in the showdown`}><span>In the showdown</span></div>;
                }
                return (
                    <Card
                        key={card.did}
                        className="small in-fan"
                        style={style}
                        label={card.unseen ? 'New card, face down' : `${card.suit} card`}
                        onClick={() => {
                            if (card.unseen) g.markSeen(card.did);
                            g.setLift({ kind: 'cred', did: card.did });
                        }}
                    >
                        {card.unseen
                            ? <CardBack suit={suitColor(card.schemaDid)} badge="New" />
                            : <CredentialFace card={card} issuerName={g.nameOf(card.vc.issuer)} />}
                    </Card>
                );
            })}
        </div>
    );
}

// Whatever has been picked up off the felt, shown large in the middle.
function Lifted() {
    const g = useGame();
    const { lift } = g;
    if (!lift) return null;
    const down = () => g.setLift(null);

    let body: ReactNode = null;
    if (lift.kind === 'id') body = <LiftedIdentity name={lift.name} />;
    if (lift.kind === 'cred') body = <LiftedCredential did={lift.did} dealt={lift.dealt} />;
    if (lift.kind === 'contact') body = <ContactSlip name={lift.name} />;
    if (lift.kind === 'bundle') body = <BundleSlip did={lift.did} />;
    if (lift.kind === 'newId') body = <NewIdentitySlip />;
    if (lift.kind === 'pickup') body = <PickupSlip />;
    if (lift.kind === 'newContact') body = <NewContactSlip did={lift.did} />;
    if (lift.kind === 'newBundle') body = <NewBundleSlip members={lift.members} />;
    if (lift.kind === 'newStock') body = <NewStockSlip />;
    if (lift.kind === 'addStock') body = <AddStockSlip did={lift.did} />;
    if (lift.kind === 'askSlip') body = <AskSlip />;
    if (lift.kind === 'checkAnswer') body = <CheckAnswerSlip did={lift.did} />;
    if (lift.kind === 'handed') body = <HandedSlip did={lift.did} />;
    if (lift.kind === 'permit') body = <PermitSlip did={lift.did} />;
    if (lift.kind === 'writePermit') body = <WritePermitSlip />;
    if (lift.kind === 'node') body = <NodeSlip />;
    if (lift.kind === 'letter') body = <LetterSlip did={lift.did} />;
    if (lift.kind === 'wire') body = <WireSlip id={lift.id} />;
    if (lift.kind === 'writeWire') body = <WriteWireSlip to={lift.to} />;
    if (lift.kind === 'mailbox') body = <MailboxSlip />;
    if (lift.kind === 'login') body = <LoginSlip did={lift.did} name={lift.name} />;
    if (lift.kind === 'boxItem') body = <BoxItemSlip did={lift.did} name={lift.name} />;
    if (lift.kind === 'newBox') body = <NewBoxSlip />;
    if (lift.kind === 'safe') body = <SafeSlip />;
    if (lift.kind === 'vote') body = <VoteSlip did={lift.did} />;
    if (lift.kind === 'callVote') body = <CallVoteSlip />;
    if (lift.kind === 'amend') body = <AmendSlip did={lift.did} />;
    if (lift.kind === 'pub') body = <PubSlip key={lift.did} did={lift.did} />;
    if (lift.kind === 'writePub') body = <WritePubSlip reply={lift.reply} boost={lift.boost} />;
    if (lift.kind === 'follow') body = <FollowSlip />;
    if (lift.kind === 'openRoom') body = <OpenRoomSlip />;
    if (lift.kind === 'joinRoom') body = <JoinRoomSlip />;
    if (lift.kind === 'seatIn') body = <SeatInSlip room={lift.room} group={lift.group} who={lift.who} />;
    if (lift.kind === 'deckCard') body = <DeckCardSlip room={lift.room} deck={lift.deck} />;
    if (lift.kind === 'roomSeat') body = <RoomSeatSlip room={lift.room} did={lift.did} rank={lift.rank} group={lift.group} />;
    if (lift.kind === 'roomGroup') body = <RoomGroupSlip room={lift.room} did={lift.did} rank={lift.rank} />;
    if (lift.kind === 'placeGroup') body = <PlaceGroupSlip room={lift.room} />;
    if (lift.kind === 'roomSetup') body = <RoomSetupSlip room={lift.room} />;
    if (lift.kind === 'checkRank') body = <CheckRankSlip room={lift.room} />;
    if (lift.kind === 'libItem') body = <LibItemSlip did={lift.did} />;
    if (lift.kind === 'book') body = <BookSlip id={lift.id} />;
    if (lift.kind === 'workshop') body = <WorkshopSlip />;
    if (lift.kind === 'rack') body = <RackSlip />;
    if (lift.kind === 'addChips') body = <AddChipsSlip />;
    if (lift.kind === 'payChips') body = <PayChipsSlip />;
    if (lift.kind === 'tip') body = <TipSlip to={lift.to} />;
    if (lift.kind === 'write') body = <WriteSlip to={lift.to} reply={lift.reply} draft={lift.draft} />;
    if (lift.kind === 'folder') body = <FolderSlip folder={lift.folder} />;
    if (lift.kind === 'asset') body = <AssetSlip did={lift.did} page={lift.page} />;
    if (lift.kind === 'note') body = <NoteSlip did={lift.did} page={lift.page} />;
    if (lift.kind === 'raw') {
        body = (
            <div className="slip wide">
                <h2>{lift.title}</h2>
                <pre>{JSON.stringify(lift.json, null, 2)}</pre>
                <div className="row end"><button onClick={down}>Put down</button></div>
            </div>
        );
    }
    if (!body) return null;

    // On a phone a lifted card is a sheet: pull it down to put it back.
    const pull = (e: React.TouchEvent) => {
        const sheet = e.currentTarget.querySelector('.slip');
        const from = e.touches[0].clientY;
        if (!sheet || sheet.scrollTop > 0 || (e.target as HTMLElement).closest('input, textarea, select, pre')) return;
        const el = e.currentTarget as HTMLElement;
        const end = (up: TouchEvent) => {
            el.removeEventListener('touchend', end);
            if (up.changedTouches[0].clientY - from > 110 && sheet.scrollTop <= 0) down();
        };
        el.addEventListener('touchend', end, { passive: true });
    };

    return (
        <div className="veil" onClick={down}>
            <div className="lifted" onClick={e => e.stopPropagation()} onTouchStart={pull}>{body}</div>
        </div>
    );
}

function LiftedIdentity({ name }: { name: string }) {
    const g = useGame();
    const { km, data } = g;
    const [flipped, setFlipped] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [newName, setNewName] = useState(name);
    const file = useRef<HTMLInputElement>(null);
    const id = data.ids.find(i => i.name === name);
    if (!id) return null;

    async function rename() {
        const next = newName.trim();
        if (!next || next === name) {
            setRenaming(false);
            return;
        }
        const ok = await g.run('Renaming…', () => km.renameId(name, next));
        if (ok) g.setLift({ kind: 'id', name: next });
    }

    async function setAvatar(picked: File) {
        await g.run('Printing the avatar…', async () => {
            const buffer = Buffer.from(await picked.arrayBuffer());
            const did = await km.createImage(buffer, { registry: id!.registry });
            await km.mergeData(name, { avatar: did });
        });
    }

    async function reprint() {
        if (await g.ask('Reprint this card with fresh keys? The identity stays the same; its key version goes up by one.', 'Reprint')) {
            // Kept wires are sealed with the identity's key, so they are resealed with the new one.
            await g.run('Rotating keys…', async () => {
                const wires = await loadWires(km, id!.did);
                await km.rotateKeys();
                if (wires.length) await saveWires(km, id!.did, wires);
            });
        }
    }

    async function discard() {
        if (await g.ask(`Discard ${name}? The identity leaves this wallet. Without a backup it can't be brought back.`, 'Discard')) {
            const ok = await g.run('Discarding…', () => km.removeId(name));
            if (ok) g.setLift(null);
        }
    }

    return (
        <>
            <Flip
                className="big"
                flipped={flipped}
                front={<div className="card" onClick={() => setFlipped(true)}><IdentityFace id={id} /></div>}
                back={
                    <div className="card">
                        <IdentityBack id={id}>
                            <button onClick={() => g.copy(id.did, 'DID')}>Copy DID</button>
                            {id.current && <button onClick={() => setRenaming(true)}>Rename</button>}
                            {id.current && <button onClick={() => file.current?.click()}>{id.avatarUrl ? 'Change avatar' : 'Avatar'}</button>}
                            {id.current && id.avatarUrl && <button onClick={() => g.run('Removing the avatar…', () => km.mergeData(name, { avatar: null }))}>Remove avatar</button>}
                            {id.current && <button onClick={() => g.setLift({ kind: 'mailbox' })}>Mailbox</button>}
                            {id.current && <button onClick={reprint}>Reprint</button>}
                            <button className="danger" onClick={discard}>Discard</button>
                        </IdentityBack>
                    </div>
                }
            />
            <input ref={file} type="file" accept="image/*" hidden onChange={e => {
                const picked = e.target.files?.[0];
                if (picked) setAvatar(picked);
                e.target.value = '';
            }} />
            {id.away && (
                <div className="slip">
                    <p>
                        {id.away === 'unknown'
                            ? `${nodeName(g.node)} doesn't know ${name}. It may live on another node, or not have reached this one yet.`
                            : `${name} lives only at ${nodeName(id.away)}. It can't sign or receive anything from here.`}
                    </p>
                    {id.away !== 'unknown' && (
                        <div className="row end"><button className="gold" onClick={() => g.moveTo(id.away!)}>Move to {nodeName(id.away)}</button></div>
                    )}
                </div>
            )}
            {renaming && (
                <form className="slip" onSubmit={e => { e.preventDefault(); rename(); }}>
                    <label>New name
                        <input value={newName} onChange={e => setNewName(e.target.value)} autoFocus />
                    </label>
                    <div className="row end">
                        <button type="button" onClick={() => setRenaming(false)}>Cancel</button>
                        <button className="gold" type="submit">Rename</button>
                    </div>
                </form>
            )}
            <div className="row centre">
                <button onClick={() => setFlipped(f => !f)}>Turn over</button>
                {!id.current && <button className="gold" onClick={async () => {
                    await g.run(`Seating ${name}…`, () => km.setCurrentId(name));
                    g.setLift(null);
                }}>Take seat</button>}
                <button onClick={() => g.setLift(null)}>Put down</button>
            </div>
            {!id.current && flipped && <p className="felt-note small">Seat this identity to rename it, set its avatar, or reprint it.</p>}
        </>
    );
}

// Amend a dealt card: change its values or its end date. Keymaster re-signs it and
// the holder's copy updates in place.
function AmendSlip({ did }: { did: string }) {
    const g = useGame();
    const { km, data } = g;
    const card = data.dealt.find(c => c.did === did);
    const subject = card?.vc.credentialSubject || {};
    const names = Object.keys(subject).filter(key => key !== 'id');
    const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(names.map(key => [key, typeof subject[key] === 'object' ? JSON.stringify(subject[key]) : String(subject[key])])));
    const [until, setUntil] = useState(card?.vc.validUntil ? String(card.vc.validUntil).slice(0, 10) : '');
    const [problem, setProblem] = useState('');
    if (!card) return null;
    const holderName = g.nameOf(subject.id) || shortDid(subject.id || '');

    async function amend() {
        const claims: Record<string, unknown> = { id: subject.id };
        for (const key of names) {
            const raw = values[key].trim();
            const old = subject[key];
            // Keep each value the kind of thing it was.
            if (typeof old === 'number') {
                if (raw === '' || isNaN(Number(raw))) return setProblem(`${key} needs a number.`);
                claims[key] = Number(raw);
            } else if (typeof old === 'boolean') {
                claims[key] = raw === 'true';
            } else if (typeof old === 'object' && old !== null) {
                try { claims[key] = JSON.parse(raw); } catch { return setProblem(`${key} isn't valid data.`); }
            } else {
                claims[key] = raw;
            }
        }
        const amended = { ...card!.vc, credentialSubject: claims };
        if (until) amended.validUntil = new Date(`${until}T23:59:59`).toISOString();
        else delete amended.validUntil;
        const ok = await g.run('Amending the card…', () => km.updateCredential(did, amended));
        if (ok) {
            g.note(`Amended. ${holderName}'s copy shows the change.`);
            g.setLift({ kind: 'cred', did, dealt: true });
        }
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); amend(); }}>
            <h2>Amend {card.suit}</h2>
            <p>Dealt to {holderName}. The card keeps its DID; you sign it again with the new values.</p>
            {names.map(key => (
                <label key={key}>{key}
                    {typeof subject[key] === 'boolean'
                        ? <select value={values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })}><option value="true">Yes</option><option value="false">No</option></select>
                        : <input value={values[key]} onChange={e => { setValues({ ...values, [key]: e.target.value }); setProblem(''); }} />}
                </label>
            ))}
            <label>Good until (leave empty for no end date)
                <input type="date" value={until} onChange={e => setUntil(e.target.value)} />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift({ kind: 'cred', did, dealt: true })}>Cancel</button>
                <button className="gold" type="submit">Sign the amendment</button>
            </div>
        </form>
    );
}

function LiftedCredential({ did, dealt }: { did: string; dealt?: boolean }) {
    const g = useGame();
    const { km, data } = g;
    const [flipped, setFlipped] = useState(false);
    const card = (dealt ? data.dealt : data.hand).find(c => c.did === did);
    if (!card) return null;
    const issuerName = g.nameOf(card.vc.issuer);
    const holderName = g.nameOf(card.vc.credentialSubject?.id) || shortDid(card.vc.credentialSubject?.id || '');

    async function discard() {
        if (await g.ask('Discard this card? It leaves your hand. The issuer can deal it to you again.', 'Discard')) {
            const ok = await g.run('Discarding…', () => km.removeCredential(did));
            if (ok) g.setLift(null);
        }
    }

    // Pinning is Keymaster's publish: the card is written onto the holder's public identity.
    async function pin(reveal: boolean) {
        const what = reveal
            ? `Pin this card face up? Its values become public: anyone who looks up ${data.me!.name} can read them.`
            : `Pin this card face down? Anyone who looks up ${data.me!.name} can see you hold a ${card!.suit} card and who issued it, but not its values.`;
        if (!(await g.ask(what, reveal ? 'Pin face up' : 'Pin face down'))) return;
        const ok = await g.run('Pinning the card…', () => km.publishCredential(did, { reveal }));
        if (ok) g.note(reveal ? 'Pinned face up on your identity' : 'Pinned face down on your identity');
    }

    async function unpin() {
        const ok = await g.run('Unpinning the card…', () => km.unpublishCredential(did));
        if (ok) g.note('Unpinned. It no longer shows on your identity.');
    }

    async function revoke() {
        if (await g.ask(`Tear up this card? ${holderName}'s copy stops verifying, and that can't be undone.`, 'Tear it up')) {
            await g.run('Revoking…', () => km.revokeCredential(did));
        }
    }

    return (
        <>
            {dealt && <p className="felt-note small">Dealt to {holderName}</p>}
            {!dealt && card.pinned && <p className="felt-note small">Pinned face {card.pinned} on your identity</p>}
            <Flip
                className="big"
                flipped={flipped}
                front={<div className="card" onClick={() => setFlipped(true)}><CredentialFace card={card} issuerName={issuerName} /></div>}
                back={
                    <div className="card">
                        <CredentialBack card={card} issuerName={issuerName}>
                            <button onClick={() => g.copy(did, 'Card DID')}>Copy DID</button>
                            <button onClick={() => g.setLift({ kind: 'raw', title: card.suit, json: card.vc })}>Raw data</button>
                            {dealt && !card.revoked && <button onClick={() => g.run('Dealing it again…', () => km.sendCredential(did), false).then(sent => sent && g.note('Sent again'))}>Deal again</button>}
                            {dealt && !card.revoked && <button className="danger" onClick={revoke}>Tear up</button>}
                            {dealt && !card.revoked && <button onClick={() => g.setLift({ kind: 'amend', did })}>Amend</button>}
                            {!dealt && !card.revoked && !card.pinned && <button onClick={() => pin(false)}>Pin face down</button>}
                            {!dealt && !card.revoked && card.pinned !== 'up' && <button onClick={() => pin(true)}>Pin face up</button>}
                            {!dealt && card.pinned && <button onClick={unpin}>Unpin</button>}
                            {!dealt && <button className="danger" onClick={discard}>Discard</button>}
                        </CredentialBack>
                    </div>
                }
            />
            <div className="row centre">
                <button onClick={() => setFlipped(f => !f)}>Turn over</button>
                <button onClick={() => g.setLift(null)}>Put down</button>
            </div>
        </>
    );
}

function NewIdentitySlip() {
    const g = useGame();
    const [name, setName] = useState('');
    const [registry, setRegistry] = useState(g.data.registries.includes('hyperswarm') ? 'hyperswarm' : g.data.registries[0] || 'hyperswarm');
    const [problem, setProblem] = useState('');

    async function draw() {
        const wanted = name.trim();
        if (!wanted) {
            setProblem('Write a name on the card first.');
            return;
        }
        if (g.data.ids.some(id => id.name === wanted)) {
            setProblem("You already hold a card with that name. Try another.");
            return;
        }
        const did = await g.run('Drawing a new identity…', () => g.km.createId(wanted, { registry }));
        if (did) g.setLift({ kind: 'id', name: wanted });
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); draw(); }}>
            <h2>Draw an identity</h2>
            <p>A new identity gets its own keys and its own crest. The name is only for you.</p>
            <label>Name on the card
                <input value={name} onChange={e => { setName(e.target.value); setProblem(''); }} placeholder="Alice" autoFocus />
            </label>
            <label>Registry
                <select value={registry} onChange={e => setRegistry(e.target.value)}>
                    {g.data.registries.map(r => <option key={r}>{r}</option>)}
                </select>
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Draw</button>
            </div>
        </form>
    );
}

function PickupSlip() {
    const g = useGame();
    const [did, setDid] = useState('');
    const [problem, setProblem] = useState('');

    async function accept() {
        const value = did.trim();
        if (!value.startsWith('did:')) {
            setProblem('Paste the DID of the card you were dealt.');
            return;
        }
        const ok = await g.run('Picking up the card…', () => g.km.acceptCredential(value));
        if (ok) {
            g.setLift(null);
            g.note('The card is in your hand, face down');
        } else if (ok === false) {
            setProblem("That card wasn't dealt to the identity in your seat.");
        }
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); accept(); }}>
            <h2>Pick up a card</h2>
            <p>Paste the DID of a credential someone issued to you.</p>
            <label>Card DID
                <input value={did} onChange={e => { setDid(e.target.value); setProblem(''); }} placeholder="did:cid:bagaaiera…" autoFocus />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Pick up</button>
            </div>
        </form>
    );
}

function NewContactSlip({ did: given }: { did?: string }) {
    const g = useGame();
    const [name, setName] = useState('');
    const [did, setDid] = useState(given || '');
    const [problem, setProblem] = useState('');

    async function add() {
        const who = name.trim();
        const value = did.trim();
        if (!who) {
            setProblem('Write a name for this person.');
            return;
        }
        if (!value.startsWith('did:')) {
            setProblem("Paste the person's DID.");
            return;
        }
        const ok = await g.run('Filing the calling card…', () => g.km.addAlias(who, value));
        if (ok) g.setLift(null);
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); add(); }}>
            <h2>Add a calling card</h2>
            <p>The name is yours alone. It isn't something they claimed.</p>
            <label>Name
                <input value={name} onChange={e => { setName(e.target.value); setProblem(''); }} placeholder="Bob" autoFocus />
            </label>
            <label>Their DID
                <input value={did} onChange={e => { setDid(e.target.value); setProblem(''); }} placeholder="did:cid:bagaaiera…" />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Add</button>
            </div>
        </form>
    );
}

function ContactSlip({ name }: { name: string }) {
    const g = useGame();
    const { km, data } = g;
    const contact = data.contacts.find(c => c.name === name);
    if (!contact) return null;
    const inBundles = data.bundles.filter(b => b.members.includes(contact.did));
    const otherBundles = data.bundles.filter(b => !b.members.includes(contact.did));

    async function remove() {
        if (await g.ask(`Remove ${name} from your address book?`, 'Remove')) {
            const ok = await g.run('Removing…', () => km.removeAlias(name));
            if (ok) g.setLift(null);
        }
    }

    return (
        <div className="slip">
            <div className="who">
                <Portrait did={contact.did} avatarUrl={contact.avatarUrl} size={72} />
                <div>
                    <h2>{contact.name}</h2>
                    <code title={contact.did}>{shortDid(contact.did)}</code>
                </div>
            </div>
            {inBundles.length > 0 && <p>In {inBundles.map(b => b.name).join(', ')}</p>}
            <div className="row wrap">
                <button onClick={() => g.copy(contact.did, 'DID')}>Copy DID</button>
                {otherBundles.map(b => (
                    <button key={b.did} onClick={() => g.run('Adding to the bundle…', () => km.addGroupMember(b.did, contact.did))}>Add to {b.name}</button>
                ))}
                <button onClick={() => g.setLift({ kind: 'newBundle', members: [contact.did] })}>New bundle</button>
                <button className="danger" onClick={remove}>Remove</button>
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

function NewBundleSlip({ members }: { members: string[] }) {
    const g = useGame();
    const [name, setName] = useState('');
    const [problem, setProblem] = useState('');

    async function band() {
        const wanted = name.trim();
        if (!wanted) {
            setProblem('Write a name on the band.');
            return;
        }
        const did = await g.run('Banding the cards together…', async () => {
            const group = await g.km.createGroup(wanted);
            for (const member of members) {
                await g.km.addGroupMember(group, member);
            }
            return group;
        });
        if (did) g.setLift({ kind: 'bundle', did });
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); band(); }}>
            <h2>New bundle</h2>
            <p>Banding {members.map(m => g.nameOf(m) || shortDid(m)).join(' and ')} together. A bundle works anywhere a person does.</p>
            <label>Name on the band
                <input value={name} onChange={e => { setName(e.target.value); setProblem(''); }} placeholder="Book club" autoFocus />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Band together</button>
            </div>
        </form>
    );
}

function BundleSlip({ did }: { did: string }) {
    const g = useGame();
    const { km, data } = g;
    const bundle = data.bundles.find(b => b.did === did);
    if (!bundle) return null;
    // Calling cards, plus this wallet's own identities: a bundle can hold either.
    const outside = [
        ...data.contacts.map(c => ({ name: c.name, did: c.did })),
        ...data.ids.filter(id => !id.away).map(id => ({ name: id.current ? 'yourself' : id.name, did: id.did })),
    ].filter(p => !bundle.members.includes(p.did));

    return (
        <div className="slip">
            <h2>{bundle.name}</h2>
            <code title={bundle.did}>{shortDid(bundle.did)}</code>
            <ul className="members">
                {bundle.members.map(member => (
                    <li key={member}>
                        <Portrait did={member} size={30} />
                        <span>{g.nameOf(member) || shortDid(member)}</span>
                        <button onClick={() => g.run('Taking the card out…', () => km.removeGroupMember(did, member))}>Take out</button>
                    </li>
                ))}
                {!bundle.members.length && <li>Empty. Add someone below.</li>}
            </ul>
            <div className="row wrap">
                {outside.map(c => (
                    <button key={c.did} onClick={() => g.run('Adding to the bundle…', () => km.addGroupMember(did, c.did))}>Add {c.name}</button>
                ))}
                <button onClick={() => g.copy(bundle.did, 'Bundle DID')}>Copy DID</button>
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}

// The brass plate on the rail: which Archon node the table is at, and a way
// to move. The wallet stays in this browser and comes along.
function NodeSlip() {
    const g = useGame();
    const [address, setAddress] = useState('');
    const others = knownNodes().filter(url => url !== g.node);
    const hasLocal = g.data.registries.includes('local');

    async function move(to: string) {
        if (to.trim() && await g.moveTo(to)) g.setLift(null);
    }

    return (
        <form className="slip" onSubmit={e => { e.preventDefault(); move(address); }}>
            <h2>This table is at {nodeName(g.node)}</h2>
            <p>
                Registries here: {g.data.registries.join(', ') || 'none found'}.{' '}
                {hasLocal ? 'Cards and identities kept on this node only stay behind when you move.' : "This node can't keep cards to itself."}
            </p>
            <p>Your wallet comes with you. Only what the node can look up changes.</p>
            {others.length > 0 && (
                <div className="row wrap">
                    {others.map(url => <button key={url} type="button" onClick={() => move(url)}>Move to {nodeName(url)}</button>)}
                </div>
            )}
            <label>Another node
                <input type="url" value={address} onChange={e => setAddress(e.target.value)} placeholder="https://archon.technology" />
            </label>
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Stay here</button>
                <button className="gold" type="submit">Move table</button>
            </div>
        </form>
    );
}
