import { FormEvent, useEffect, useState } from 'react';
import { connectNode, hasWallet, nodeUrl, openWallet, recoverFromPhrase, setNodeUrl, Keymaster } from './wallet';
import { GameProvider } from './game';
import Table from './Table';

// The door: connect to the node, then open or create the wallet.
// Four aces, one in each corner of the empty table. Decoration only.
const SUITS = [
    { mark: '♠', name: 'spade', corner: 'tl' },
    { mark: '♥', name: 'heart', corner: 'tr' },
    { mark: '♣', name: 'club', corner: 'bl' },
    { mark: '♦', name: 'diamond', corner: 'br' },
];
function CornerCards() {
    return (
        <div className="corner-cards" aria-hidden="true">
            {SUITS.map(suit => (
                <div key={suit.name} className={`corner-card ${suit.corner} ${suit.name}`}>
                    <span className="pip top">A<i>{suit.mark}</i></span>
                    <span className="centre">{suit.mark}</span>
                    <span className="pip bottom">A<i>{suit.mark}</i></span>
                </div>
            ))}
        </div>
    );
}

export default function App() {
    const [km, setKm] = useState<Keymaster | null>(null);
    const [exists, setExists] = useState<boolean | null>(null);
    const [passphrase, setPassphrase] = useState('');
    const [again, setAgain] = useState('');
    const [url, setUrl] = useState(nodeUrl());
    const [problem, setProblem] = useState('');
    const [opening, setOpening] = useState(false);
    const [recovering, setRecovering] = useState(false);
    const [phrase, setPhrase] = useState('');
    const [recovered, setRecovered] = useState<{ keymaster: Keymaster; found: number } | null>(null);

    useEffect(() => {
        hasWallet().then(setExists, () => setExists(false));
    }, []);

    async function sitDown(event: FormEvent) {
        event.preventDefault();
        setProblem('');
        if (!passphrase) {
            setProblem('Enter a passphrase first.');
            return;
        }
        if (recovering) {
            const count = phrase.trim().split(/\s+/).filter(Boolean).length;
            if (count !== 12 && count !== 24) {
                setProblem('A recovery phrase is twelve words.');
                return;
            }
            if (passphrase !== again) {
                setProblem("Those passphrases don't match.");
                return;
            }
            if (exists && !window.confirm('This replaces the wallet in this browser with the one from the recovery phrase. Anything in the current wallet that was not backed up is lost. Go ahead?')) return;
            setOpening(true);
            try {
                setNodeUrl(url);
                await connectNode();
                const result = await recoverFromPhrase(phrase, passphrase);
                setPhrase('');
                if (result.found) setKm(result.keymaster);
                else setRecovered(result);
            } catch (error: any) {
                const text = error?.message || String(error);
                setProblem(text.includes('mnemonic') ? "Those words aren't a valid recovery phrase. Check the spelling and the order." : text);
            } finally {
                setOpening(false);
            }
            return;
        }
        if (!exists && passphrase !== again) {
            setProblem("Those passphrases don't match.");
            return;
        }
        setOpening(true);
        try {
            setNodeUrl(url);
            await connectNode();
            setKm(await openWallet(passphrase, !exists));
        } catch (error: any) {
            const text = error?.message || String(error);
            setProblem(text.includes('Incorrect passphrase') ? "That passphrase doesn't open this wallet." : text);
        } finally {
            setOpening(false);
        }
    }

    if (km) {
        return (
            <GameProvider km={km}>
                <Table />
            </GameProvider>
        );
    }

    if (recovered) {
        return (
            <div className="room">
                <div className="rail">
                    <div className="felt door">
                        <CornerCards />
                        <div className="slip door-slip">
                            <h1>No backup found</h1>
                            <p>The phrase is valid and the wallet now has its keys, but this node holds no backup for it, so the wallet is empty. If you backed up at another node, sit down and move the table there, or try again later.</p>
                            <button className="gold" onClick={() => setKm(recovered.keymaster)}>Sit down</button>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="room">
            <div className="rail">
                <div className="felt door">
                        <CornerCards />
                    <form className="slip door-slip" onSubmit={sitDown}>
                        <h1>Keymaster card table</h1>
                        <p>{recovering
                            ? 'Enter your recovery phrase and choose a passphrase for this browser. Your identities and cards come back from your last network backup.'
                            : exists ? 'Your wallet is at the table. Enter its passphrase to sit down.' : 'Choose a passphrase to open a new wallet. It stays in this browser.'}</p>
                        {recovering && (
                            <label>Recovery phrase
                                <textarea rows={3} value={phrase} onChange={e => setPhrase(e.target.value)} placeholder="twelve words, in order" autoComplete="off" spellCheck={false} />
                            </label>
                        )}
                        <label>{recovering ? 'New passphrase' : 'Passphrase'}
                            <input type="password" value={passphrase} onChange={e => setPassphrase(e.target.value)} autoFocus autoComplete={exists ? 'current-password' : 'new-password'} />
                        </label>
                        {(exists === false || recovering) && (
                            <label>Passphrase again
                                <input type="password" value={again} onChange={e => setAgain(e.target.value)} autoComplete="new-password" />
                            </label>
                        )}
                        <label>Archon node
                            <input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://archon.technology" />
                        </label>
                        {problem && <p className="problem" role="alert">{problem}</p>}
                        <button className="gold" type="submit" disabled={opening || exists === null}>
                            {opening ? 'Opening…' : recovering ? 'Recover the wallet' : exists ? 'Sit down' : 'Open a wallet'}
                        </button>
                        <button type="button" className="ghost dark" onClick={() => { setRecovering(!recovering); setProblem(''); }}>
                            {recovering ? 'Back' : 'Recover from a recovery phrase'}
                        </button>
                    </form>
                </div>
            </div>
        </div>
    );
}
