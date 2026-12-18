// The wallet wiring, following Archon's own react-wallet: one node URL, a
// browser wallet store, and a Keymaster built from the passphrase.
import DrawbridgeClient from '@didcid/clients/drawbridge';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import Keymaster from '@didcid/keymaster';
import WalletWeb from '@didcid/keymaster/wallet/web';
import CipherWeb from '@didcid/cipher/web';
import type { Buffer } from 'buffer';

const GATEKEEPER_KEY = 'gatekeeperUrl';
const NODES_KEY = 'cardTable.nodes';
export const DEFAULT_URL = import.meta.env.VITE_GATEKEEPER_URL || 'https://archon.technology';

const gatekeeper = new DrawbridgeClient();
export const cipher = new CipherWeb();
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
    await gatekeeper.connect({ url: nodeUrl() });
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
    await (create ? keymaster.loadOrCreateWallet() : keymaster.loadWallet());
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
