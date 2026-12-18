// A card picked up with a tap, waiting to be put somewhere.
//
// Dragging needs a mouse. On a touch screen a card is picked up with one tap
// and placed with another: the places that take it light up, and a bar at the
// bottom says what is held. The held card is kept here, outside React, so that
// a tap anywhere on the felt can read it.
import { useSyncExternalStore } from 'react';

export interface Held {
    type: string;
    value: string;
    label: string;
    // The zone a phone should turn to, so the places that take the card are in view.
    zone?: string;
    open?: () => void;
}

let held: Held | null = null;
const watchers = new Set<() => void>();

export const touch = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
export const holding = () => held;

export function hold(next: Held | null) {
    held = next;
    // Drop targets carry data-accepts; the stylesheet lights up the ones that match.
    if (next) document.body.dataset.held = next.type;
    else delete document.body.dataset.held;
    watchers.forEach(watch => watch());
    if (next) window.dispatchEvent(new CustomEvent('phone-zone', { detail: next.zone || 'The roster' }));
}

export const useHeld = () => useSyncExternalStore(
    watch => { watchers.add(watch); return () => { watchers.delete(watch); }; },
    () => held,
);
