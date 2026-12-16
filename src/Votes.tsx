// Table votes: Keymaster polls.
//
// A vote is a sealed vault holding the question and choices. The caller adds
// voters (who get a key), sends it out as a notice, and counts ballots as they
// come back. A ballot is sealed to the caller. Results stay with the caller
// until they post them on the vote.
import { useState } from 'react';
import { useGame, Vote } from './game';
import { shortDid } from './crest';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// Whether the seated identity still has a ballot to cast.
export const awaitsBallot = (vote: Vote) => vote.eligible && !vote.voted && !vote.closed;

// Open votes, on the rail at the bottom of the showdown.
export function Votes() {
    const g = useGame();
    const votes = g.data.votes;
    if (!votes.length) return null;
    return (
        <div className="permits votes" aria-label="Votes">
            <span className="permits-title">Votes</span>
            {votes.map(vote => (
                <button key={vote.did} className={`permit vote ${awaitsBallot(vote) ? 'waiting' : ''}`} onClick={() => g.setLift({ kind: 'vote', did: vote.did })}>
                    <span className="vote-mark" aria-hidden="true">{vote.voted ? '✓' : ''}</span>
                    <strong>{vote.name}</strong>
                    <span>{vote.mine ? (vote.counts ? `${vote.counts.received} of ${vote.counts.eligible} in` : 'Yours') : vote.closed ? 'Closed' : vote.voted ? 'Ballot cast' : 'Your ballot is due'}</span>
                </button>
            ))}
        </div>
    );
}

// Call a vote: the question, the choices and when it closes.
export function CallVoteSlip() {
    const g = useGame();
    const { km } = g;
    const week = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const local = new Date(week.getTime() - week.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const [name, setName] = useState('');
    const [question, setQuestion] = useState('');
    const [choices, setChoices] = useState('');
    const [closes, setCloses] = useState(local);
    const [problem, setProblem] = useState('');

    async function call() {
        const options = choices.split('\n').map(line => line.trim()).filter(Boolean);
        const title = name.trim();
        if (!title) return setProblem('Give the vote a short name.');
        if (options.length < 2 || options.length > 10) return setProblem('Write between 2 and 10 choices, one on each line.');
        const deadline = new Date(closes);
        if (isNaN(deadline.getTime()) || deadline.getTime() < Date.now()) return setProblem('Pick a closing time in the future.');
        if ((await km.listAliases())[title]) return setProblem(`Something on the table is already called "${title}".`);
        const did = await g.run('Calling the vote…', async () => {
            const made = await km.createPoll({ version: 2, name: title, description: question.trim() || title, options, deadline: deadline.toISOString() });
            await km.addAlias(title, made);
            return made;
        });
        if (did) g.setLift({ kind: 'vote', did });
    }

    return (
        <form className="slip vote-slip" onSubmit={e => { e.preventDefault(); call(); }}>
            <h2>Call a vote</h2>
            <p>Only you and the voters you add can read it. Each ballot comes back sealed to you.</p>
            <label>Name
                <input value={name} onChange={e => { setName(e.target.value); setProblem(''); }} placeholder="Team lunch" autoFocus />
            </label>
            <label>Question
                <input value={question} onChange={e => setQuestion(e.target.value)} placeholder="Where should we eat on Friday?" />
            </label>
            <label>Choices, one on each line
                <textarea rows={4} value={choices} onChange={e => { setChoices(e.target.value); setProblem(''); }} placeholder={'Tacos\nRamen\nPizza'} />
            </label>
            <label>Closes
                <input type="datetime-local" value={closes} onChange={e => { setCloses(e.target.value); setProblem(''); }} />
            </label>
            {problem && <p className="problem" role="alert">{problem}</p>}
            <div className="row end">
                <button type="button" onClick={() => g.setLift(null)}>Cancel</button>
                <button className="gold" type="submit">Call the vote</button>
            </div>
        </form>
    );
}

// A vote lifted off the rail: cast a ballot, and for the caller, run it.
export function VoteSlip({ did }: { did: string }) {
    const g = useGame();
    const { km, data } = g;
    const vote = data.votes.find(v => v.did === did);
    const [choice, setChoice] = useState<number | null>(null);
    const [adding, setAdding] = useState('');
    if (!vote) return null;
    const me = data.me!;
    const nameOf = (voter: string) => voter === me.did ? 'You' : g.nameOf(voter) || shortDid(voter);
    const total = vote.tally ? Math.max(1, ...vote.tally.map(t => t.count)) : 1;

    // People and bundles who could be given a ballot.
    const people = [
        ...data.contacts.map(c => ({ value: c.did, label: c.name })),
        ...data.ids.filter(id => !id.away && id.did !== me.did).map(id => ({ value: id.did, label: id.name })),
    ].filter(p => !vote.voters.includes(p.value));
    const bundles = data.bundles.filter(b => b.members.length);

    async function cast() {
        if (choice === null) return;
        const label = choice === 0 ? 'a blank ballot' : `"${vote!.options[choice - 1]}"`;
        if (!(await g.ask(`Cast ${label}? A ballot can't be changed after it's handed in.`, 'Cast ballot'))) return;
        const ok = await g.run('Casting your ballot…', async () => {
            const ballot = await km.votePoll(did, choice);
            // The caller's own ballot goes straight into the count; others send theirs back.
            if (vote!.mine) await km.updatePoll(ballot);
            else await km.sendBallot(ballot, did);
            return true;
        });
        if (ok) g.note(vote!.mine ? 'Your ballot is counted' : 'Ballot sent to the caller');
    }

    async function add() {
        if (!adding) return;
        const bundle = bundles.find(b => b.did === adding);
        const dids = bundle ? bundle.members.filter(m => !vote!.voters.includes(m) && m !== me.did) : [adding];
        const ok = await g.run('Adding voters…', async () => {
            for (const voter of dids) await km.addPollVoter(did, voter);
            return true;
        });
        if (ok) setAdding('');
    }

    async function send() {
        if (!(await g.ask(`Send this vote to its ${vote!.voters.length} ${vote!.voters.length === 1 ? 'voter' : 'voters'}? Each gets a notice with the vote.`, 'Send out'))) return;
        const ok = await g.run('Sending the vote out…', () => km.sendPoll(did), false);
        if (ok) g.note('Sent to the voters');
    }

    async function post(reveal: boolean) {
        const what = reveal ? 'the tally and who voted for what' : 'the tally, without who voted for what';
        if (!(await g.ask(`Post ${what}? Every voter will be able to read it on the vote.`, 'Post results'))) return;
        const ok = await g.run('Posting the results…', () => km.publishPoll(did, { reveal }));
        if (ok) g.note('Results posted');
    }

    async function remove() {
        if (vote!.mine) {
            if (!(await g.ask(`Destroy the vote "${vote!.name}"? Nobody will be able to open it again. This can't be undone.`, 'Destroy'))) return;
            const ok = await g.run('Destroying the vote…', async () => { await km.revokeDID(did); await km.removeAlias(vote!.name); return true; });
            if (ok) g.setLift(null);
        } else {
            if (!(await g.ask(`Take "${vote!.name}" off your table? The vote itself isn't affected.`, 'Take it off'))) return;
            const ok = await g.run('Taking it off…', () => km.removeAlias(vote!.name));
            if (ok) g.setLift(null);
        }
    }

    return (
        <div className="slip wide vote-slip">
            <div className="row">
                <h2>{vote.name}</h2>
                <span className="hint">{vote.closed ? 'Closed' : 'Closes'} {when(vote.deadline)}</span>
            </div>
            <p>{vote.question}</p>
            <span className="hint">Called by {vote.mine ? 'you' : g.nameOf(vote.owner) || shortDid(vote.owner)}</span>

            {awaitsBallot(vote) && (
                <fieldset className="ballot">
                    <legend>Your ballot</legend>
                    {vote.options.map((option, i) => (
                        <label className="tick" key={i}>
                            <input type="radio" name="ballot" checked={choice === i + 1} onChange={() => setChoice(i + 1)} />
                            {option}
                        </label>
                    ))}
                    <label className="tick blank">
                        <input type="radio" name="ballot" checked={choice === 0} onChange={() => setChoice(0)} />
                        Hand in a blank ballot
                    </label>
                    <div className="row"><button className="gold" disabled={choice === null} onClick={cast}>Cast ballot</button></div>
                </fieldset>
            )}
            {vote.voted && <p className="hint">You've cast your ballot.</p>}
            {!vote.eligible && !vote.mine && <p className="hint">The identity in your seat isn't a voter in this one.</p>}
            {vote.closed && !vote.voted && vote.eligible && <p className="hint">It closed before you cast a ballot.</p>}

            {vote.tally && (
                <>
                    <h3>{vote.final ? 'Result' : 'Count so far'}{vote.counts ? ` · ${vote.counts.received} of ${vote.counts.eligible} ballots in` : ''}</h3>
                    <ul className="tally">
                        {vote.tally.filter(t => t.vote !== 0 || t.count > 0).map(t => (
                            <li key={t.vote}>
                                <span>{t.vote === 0 ? 'Blank' : t.option}</span>
                                <span className="bar"><i style={{ width: `${(t.count / total) * 100}%` }} /></span>
                                <strong>{t.count}</strong>
                            </li>
                        ))}
                    </ul>
                    {vote.ballots && vote.ballots.length > 0 && (
                        <span className="hint">{vote.ballots.map(b => `${nameOf(b.voter)}: ${b.vote === 0 ? 'blank' : b.option}`).join(' · ')}</span>
                    )}
                </>
            )}
            {!vote.tally && !vote.mine && <p className="hint">The caller hasn't posted results.</p>}

            {vote.mine && (
                <>
                    <h3>Voters</h3>
                    <div className="row wrap">
                        <span className="holder">You (caller)</span>
                        {vote.voters.map(voter => (
                            <span className="holder" key={voter}>
                                {nameOf(voter)}
                                <button className="quiet" aria-label={`Remove ${nameOf(voter)} as a voter`} onClick={() => g.run('Removing the voter…', () => km.removePollVoter(did, voter))}>×</button>
                            </span>
                        ))}
                    </div>
                    {!vote.closed && (
                        <div className="row">
                            <select aria-label="Add a voter" value={adding} onChange={e => setAdding(e.target.value)}>
                                <option value="">Add a voter…</option>
                                {people.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                                {bundles.map(b => <option key={b.did} value={b.did}>Everyone in {b.name}</option>)}
                            </select>
                            <button disabled={!adding} onClick={add}>Add</button>
                        </div>
                    )}
                    <div className="row wrap">
                        {!vote.closed && <button className="gold" disabled={!vote.voters.length} onClick={send}>Send out</button>}
                        {!vote.posted && <button disabled={!vote.final} onClick={() => post(false)}>Post the tally</button>}
                        {!vote.posted && <button disabled={!vote.final} onClick={() => post(true)}>Post with names</button>}
                        {vote.posted && <button onClick={() => g.run('Taking the results down…', () => km.unpublishPoll(did))}>Take results down</button>}
                    </div>
                    {!vote.final && <span className="hint">Results can be posted once every ballot is in or the vote has closed.</span>}
                </>
            )}

            <div className="row wrap">
                <button onClick={() => g.copy(did, 'Vote DID')}>Copy DID</button>
                <button className="danger" onClick={remove}>{vote.mine ? 'Destroy' : 'Take off the table'}</button>
            </div>
            <div className="row end"><button onClick={() => g.setLift(null)}>Put down</button></div>
        </div>
    );
}
