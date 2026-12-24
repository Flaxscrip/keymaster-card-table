// The browser's back button walks the Table's own screens instead of leaving.
//
// Each piece of the Table that counts as "where you are" registers a part: how
// to read it and how to put it back. Together the parts make a snapshot, and a
// new snapshot becomes a new entry in the browser's history. Going back hands
// the earlier snapshot to every part.
//
// Two rules keep it feeling like an app:
//  - Closing something (a change that lands on the entry before this one) goes
//    back in history instead of adding an entry, so Back never reopens what was
//    just closed.
//  - Only something the person did adds an entry. After Back or Forward, until
//    the next tap or key, any difference is written onto the entry arrived at.
import { useEffect, useRef } from 'react';

interface Part { get: () => unknown; set: (value: unknown) => void; base: string }
const parts = new Map<string, Part>();
const stack: string[] = [];             // the snapshots of the entries seen in this page's life
let at = -1;                            // which entry the Table is on; -1 before the first look
let settling = false;                   // just arrived by Back or Forward
let arrived: Record<string, unknown> = {};
let queued = false;

const snapshot = () => {
    const now: Record<string, unknown> = {};
    for (const key of [...parts.keys()].sort()) {
        const value = parts.get(key)!.get();
        if (JSON.stringify(value) !== parts.get(key)!.base) now[key] = value;
    }
    return JSON.stringify(now);
};
const entry = (snap: string) => ({ cardTable: { at, snap } });

function sync(amend = false) {
    queued = false;
    const snap = snapshot();
    if (at < 0) {
        // The first look: adopt the entry the page was opened on.
        at = Number(history.state?.cardTable?.at) || 0;
        stack[at] = snap;
        history.replaceState(entry(snap), '');
        return;
    }
    if (snap === stack[at]) return;
    if (settling || amend) {
        stack[at] = snap;
        history.replaceState(entry(snap), '');
    } else if (at > 0 && snap === stack[at - 1]) {
        history.back();
    } else {
        at += 1;
        stack.length = at;
        stack[at] = snap;
        history.pushState(entry(snap), '');
    }
}

// Say that where-you-are may have changed. Several in a row count once.
export function mark() {
    if (queued) return;
    queued = true;
    setTimeout(sync, 0);
}
// The same place, refined (a search being typed): rewrite this entry, add none.
export const amend = () => sync(true);

export function register(key: string, get: () => unknown, set: (value: any) => void, base: unknown = null) {
    parts.set(key, { get, set, base: JSON.stringify(base) });
    // A part that appears while arriving somewhere takes its place from that entry.
    if (settling && key in arrived && JSON.stringify(get()) !== JSON.stringify(arrived[key])) set(arrived[key]);
    mark();
    return () => { parts.delete(key); };
}

// A piece of React state that is part of where-you-are.
export function useBack<T>(key: string, value: T, set: (value: T) => void, base: T) {
    const now = useRef(value), put = useRef(set);
    now.current = value;
    put.current = set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => register(key, () => now.current, (next: T) => put.current(next), base), [key]);
    const told = JSON.stringify(value);
    useEffect(mark, [told]);
}

if (typeof window !== 'undefined') {
    window.addEventListener('popstate', event => {
        const seen = event.state?.cardTable;
        if (!seen) return;
        at = seen.at;
        stack[at] = seen.snap;
        try { arrived = JSON.parse(seen.snap); } catch { arrived = {}; }
        settling = true;
        for (const [key, part] of parts) {
            const next = key in arrived ? arrived[key] : JSON.parse(part.base);
            if (JSON.stringify(part.get()) !== JSON.stringify(next)) part.set(next);
        }
    });
    const acted = () => { settling = false; };
    window.addEventListener('pointerdown', acted, true);
    window.addEventListener('keydown', acted, true);
}
