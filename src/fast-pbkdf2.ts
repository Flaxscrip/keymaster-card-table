// Stands in for @noble/hashes/pbkdf2.js (see the alias in vite.config.ts).
//
// Keymaster locks the wallet with PBKDF2: 100,000 rounds of SHA-512 over the
// passphrase, done in JavaScript by @noble/hashes. That is a quarter of a
// second on a laptop, but half a minute on a device whose browser runs
// JavaScript without its compiler (an iPhone or iPad in Lockdown Mode, for
// one). The browser's own PBKDF2 gives the same bytes in a few hundredths of
// a second, so it is used wherever the browser offers it: on https pages and
// on localhost. Elsewhere the JavaScript one runs as before, giving way to
// the page less often, since each pause costs time too.
// @ts-ignore: the real module, by its file so the alias doesn't loop
import { pbkdf2, pbkdf2Async as inScript } from '../node_modules/@noble/hashes/pbkdf2.js';
import { sha512 } from '@noble/hashes/sha2.js';

export { pbkdf2 };

type Bytes = Uint8Array | string;
const bytes = (value: Bytes) => typeof value === 'string' ? new TextEncoder().encode(value) : value;

export async function pbkdf2Async(hash: unknown, password: Bytes, salt: Bytes, opts: { c: number; dkLen?: number; asyncTick?: number }): Promise<Uint8Array> {
    const subtle = globalThis.crypto?.subtle;
    if (subtle && hash === sha512) {
        try {
            const key = await subtle.importKey('raw', bytes(password) as BufferSource, 'PBKDF2', false, ['deriveBits']);
            return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: bytes(salt) as BufferSource, iterations: opts.c }, key, (opts.dkLen ?? 32) * 8));
        } catch { /* fall through to JavaScript */ }
    }
    return inScript(hash as Parameters<typeof inScript>[0], password, salt, { asyncTick: 100, ...opts });
}
