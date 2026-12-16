// Wires: DIDComm messages.
//
// A wire goes straight to the receiver's mailbox, a relay address published on
// their identity. Nothing is written to a registry, so it is quick and leaves
// no record, but it only works between players who have each put up a mailbox.
// The relay hands a wire over once, so the table keeps its own copy, sealed
// with the identity's key the same way the wallet is.
import { basicMessage, BASIC_MESSAGE_TYPE, ISSUE_CREDENTIAL_TYPE, isCashuTokenMessage } from '@didcid/keymaster/didcomm-protocols';
import { cipher, DEFAULT_URL, knownNodes, nodeName } from './wallet';
import type { Keymaster } from './wallet';

export interface Wire {
    id: string;
    from: string;
    to: string[];
    text: string;
    date: string;
    sent?: boolean;
    unread?: boolean;
    // 'card' carries a credential; 'chips' carries ecash; 'other' is a kind the table doesn't read.
    kind: 'message' | 'card' | 'chips' | 'other';
    unsigned?: boolean;
    message: any;
}

const KEY = 'cardTable.wires';

function shelf(): Record<string, string> {
    try {
        return JSON.parse(localStorage.getItem(KEY) || '{}');
    } catch {
        return {};
    }
}

export async function loadWires(km: Keymaster, did: string): Promise<Wire[]> {
    const sealed = shelf()[did];
    if (!sealed) return [];
    try {
        const keypair = await km.fetchKeyPair();
        return JSON.parse(cipher.decryptMessage(keypair!.privateJwk, sealed));
    } catch {
        return [];
    }
}

export async function saveWires(km: Keymaster, did: string, wires: Wire[]): Promise<void> {
    const keypair = await km.fetchKeyPair();
    const all = shelf();
    all[did] = cipher.encryptMessage(keypair!.publicJwk, JSON.stringify(wires));
    localStorage.setItem(KEY, JSON.stringify(all));
}

// The relay address published on an identity, if it has one.
export function mailboxOf(doc: any): string | undefined {
    const service = (doc?.didDocument?.service || []).find((s: any) => s.type === 'DIDCommMessaging');
    const endpoint = service?.serviceEndpoint;
    return typeof endpoint === 'string' ? endpoint : endpoint?.uri;
}

// Whether an identity takes tips: it has published a Lightning address.
export function takesTips(doc: any): boolean {
    return (doc?.didDocument?.service || []).some((s: any) => s.type === 'Lightning');
}

// A relay only players on the same network can reach.
export function homeOnly(address: string): boolean {
    try {
        const host = new URL(address).hostname;
        return host === 'localhost' || host.endsWith('.local') || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
    } catch {
        return false;
    }
}

// Relays offered by the nodes this browser has sat at, plus the public node,
// so there is always one the whole network can reach.
export async function relays(): Promise<{ node: string; address: string }[]> {
    const nodes = [...new Set([...knownNodes(), DEFAULT_URL, 'https://archon.technology'])];
    const found = await Promise.all(nodes.map(async url => {
        try {
            const reply = await fetch(`${url}/api/v1/didcomm-endpoint`).then(r => r.json());
            return reply?.endpoint ? { node: nodeName(url), address: reply.endpoint as string } : null;
        } catch {
            return null;
        }
    }));
    return found.filter(Boolean) as { node: string; address: string }[];
}

function read(entry: any): Wire {
    const message = entry.message || {};
    let kind: Wire['kind'] = 'other';
    let text = '';
    if (message.type === BASIC_MESSAGE_TYPE) {
        kind = 'message';
        text = String(message.body?.content ?? '');
    } else if (message.type === ISSUE_CREDENTIAL_TYPE) {
        kind = 'card';
        text = message.body?.comment || 'A card, dealt to you by wire.';
    } else if (isCashuTokenMessage(message)) {
        kind = 'chips';
        text = 'Chips, sent to you by wire. The chip rack is not open yet; they are safe at your mailbox until it is.';
    }
    return {
        id: entry.id,
        from: message.from || '',
        to: message.to || [],
        text,
        date: message.created_time ? new Date(message.created_time * 1000).toISOString() : new Date().toISOString(),
        unread: true,
        kind,
        unsigned: !entry.metadata?.authenticated,
        message,
    };
}

// Empty the mailbox into the table's own store. Chips stay at the relay until
// they are redeemed, so they are shown but never removed.
export async function collectWires(km: Keymaster, did: string, mailbox: string): Promise<number> {
    const endpoint = /^https?:/.test(mailbox) ? mailbox : undefined;
    const arrived = await km.receiveDidComm({ ack: false, endpoint });
    if (!arrived.length) return 0;
    const kept = await loadWires(km, did);
    const fresh = arrived.map(read).filter(wire => !kept.some(k => k.id === wire.id));
    if (fresh.length) await saveWires(km, did, [...fresh, ...kept]);
    const done = arrived.filter(entry => !isCashuTokenMessage(entry.message)).map(entry => entry.id);
    if (done.length) await km.ackDidComm(done, { endpoint });
    return fresh.length;
}

export async function sendWire(km: Keymaster, did: string, to: string, text: string): Promise<void> {
    const message = { ...basicMessage(text), created_time: Math.floor(Date.now() / 1000) };
    const ids = await km.sendDidComm(message, to);
    const wire: Wire = {
        id: `sent-${ids[0] || Date.now()}`, from: did, to: [to], text, date: new Date().toISOString(), sent: true, kind: 'message', message,
    };
    await saveWires(km, did, [wire, ...await loadWires(km, did)]);
}

export async function changeWires(km: Keymaster, did: string, change: (wires: Wire[]) => Wire[]): Promise<void> {
    await saveWires(km, did, change(await loadWires(km, did)));
}
