// The wallet wiring, following Archon's own react-wallet: one node URL, a
// browser wallet store, and a Keymaster built from the passphrase.
import DrawbridgeClient from '@didcid/clients/drawbridge';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import Keymaster from '@didcid/keymaster';
import WalletWeb from '@didcid/keymaster/wallet/web';
import CipherWeb from '@didcid/cipher/web';
import type { Buffer } from 'buffer';
import { timed } from './timing';

const GATEKEEPER_KEY = 'gatekeeperUrl';
const NODES_KEY = 'cardTable.nodes';
// An https page may not call an http node, so a Table served over https
// reaches a plain-http node through its own server, which passes /node on
// (see service/serve.mjs).
const BUILT_URL = import.meta.env.VITE_GATEKEEPER_URL || 'https://archon.technology';
export const DEFAULT_URL = location.protocol === 'https:' && BUILT_URL.startsWith('http:') ? `${location.origin}/node` : BUILT_URL;

const gatekeeper = new DrawbridgeClient();
export const cipher = new CipherWeb();

// ---- Reading a DID once per table load ----
// Setting the table asks Keymaster for groups, schemas, permits, mail and so
// on, and each of those walks every DID the identity owns and resolves it
// again, one after another. While a load is running, an answer from the node
// is kept in memory and reused, and two requests for the same DID share one
// call. Nothing is kept once the load ends, nothing is written to storage, and
// any write through this client (a new DID, an update, a revocation) drops
// what is held, so a signature is never made over an old copy.
const reads = new Map<string, Promise<any>>();
let loads = 0;
{
    const client = gatekeeper as any;
    const resolve = client.resolveDID.bind(client);
    client.resolveDID = (did: string, options?: unknown) => {
        if (!loads) return resolve(did, options);
        const key = `${did} ${options ? JSON.stringify(options) : ''}`;
        if (!reads.has(key)) reads.set(key, resolve(did, options));
        // Each caller gets its own copy: Keymaster changes the documents it is given.
        return reads.get(key)!.then(doc => structuredClone(doc));
    };
    for (const write of ['createDID', 'updateDID', 'deleteDID']) {
        const send = client[write].bind(client);
        client[write] = async (...args: unknown[]) => {
            reads.clear();
            try { return await send(...args); } finally { reads.clear(); }
        };
    }
}
export async function readingOnce<T>(job: () => Promise<T>): Promise<T> {
    loads++;
    try { return await job(); } finally { if (--loads === 0) reads.clear(); }
}
// Ask for many DIDs at once, so the walks that follow find them already read.
export const readAhead = (dids: string[]) => Promise.all([...new Set(dids)].map(did => (gatekeeper as any).resolveDID(did).catch(() => null)));

const walletStore = new WalletWeb();

export function nodeUrl(): string {
    return localStorage.getItem(GATEKEEPER_KEY) || DEFAULT_URL;
}

export function setNodeUrl(url: string) {
    localStorage.setItem(GATEKEEPER_KEY, url.trim().replace(/\/+$/, ''));
}

export function nodeName(url: string = nodeUrl()): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

// Nodes this browser has sat at, most recent first.
export function knownNodes(): string[] {
    try {
        return JSON.parse(localStorage.getItem(NODES_KEY) || '[]');
    } catch {
        return [];
    }
}

function rememberNode(url: string) {
    localStorage.setItem(NODES_KEY, JSON.stringify([url, ...knownNodes().filter(known => known !== url)].slice(0, 6)));
}

export async function connectNode(): Promise<void> {
    await timed('connect to the node', () => gatekeeper.connect({ url: nodeUrl() }));
    rememberNode(nodeUrl());
}

// Point the same wallet at another node. The wallet lives in this browser, so
// it comes along; only what the node can resolve changes. A node that doesn't
// answer leaves the table where it was.
export async function switchNode(address: string): Promise<void> {
    const typed = address.trim();
    let url: string;
    try {
        url = new URL(/^https?:\/\//.test(typed) ? typed : `https://${typed}`).origin;
    } catch {
        throw new Error("That isn't a node address.");
    }
    const previous = nodeUrl();
    reads.clear();
    await gatekeeper.connect({ url });
    try {
        await gatekeeper.listRegistries();
    } catch {
        await gatekeeper.connect({ url: previous });
        throw new Error(`Couldn't reach ${nodeName(url)}. The table stays at ${nodeName(previous)}.`);
    }
    setNodeUrl(url);
    rememberNode(url);
}

export async function hasWallet(): Promise<boolean> {
    return !!(await walletStore.loadWallet());
}

// `create` is the first-run flow only. Opening an existing wallet never mints
// a replacement: a wrong passphrase must fail, not start a new wallet.
// The Library keeps its items on a private node behind a door. This is the same
// wallet with a second Keymaster that talks to that node through the door, so
// the wallet itself signs what it files there. The passphrase is the one the
// open wallet already holds in memory.
let opened = '';
export async function doorKeymaster(url: string, token: string): Promise<Keymaster> {
    const door = new GatekeeperClient();
    door.addCustomHeader('authorization', `Bearer ${token}`);
    await door.connect({ url });
    return new Keymaster({ gatekeeper: door, wallet: walletStore, cipher, passphrase: opened });
}

export async function openWallet(passphrase: string, create: boolean): Promise<Keymaster> {
    opened = passphrase;
    const keymaster = new Keymaster({ gatekeeper, wallet: walletStore, cipher, passphrase });
    await timed('unlock the wallet', () => create ? keymaster.loadOrCreateWallet() : keymaster.loadWallet());
    return keymaster;
}

// Rebuild the wallet from its recovery phrase. The phrase alone gives the keys;
// the identities and cards come back only if the wallet was backed up to the
// network. This replaces whatever wallet is in this browser.
export async function recoverFromPhrase(phrase: string, passphrase: string): Promise<{ keymaster: Keymaster; found: number }> {
    opened = passphrase;
    const keymaster = new Keymaster({ gatekeeper, wallet: walletStore, cipher, passphrase });
    await keymaster.newWallet(phrase.trim().toLowerCase().split(/\s+/).join(' '), true);
    await keymaster.recoverWallet();
    return { keymaster, found: (await keymaster.listIds()).length };
}

export type { Keymaster };

// Raw bytes of an IPFS object, used to show avatar images.
export async function fetchData(cid: string): Promise<Buffer | null> {
    return gatekeeper.getData(cid);
}
