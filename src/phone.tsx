// The table on a phone.
//
// A phone can't show the whole felt, so it shows one zone at a time. The other
// zones wait as a fan of small cards along the bottom: tap one, or swipe
// sideways. Nothing about the games changes; this reads the zones a game has
// laid out and shows one of them.
import { useEffect, useRef, useState } from 'react';
import { hold, useHeld } from './hold';

const QUERY = '(max-width: 640px), (max-height: 500px) and (pointer: coarse)';

export function usePhone(): boolean {
    const [phone, setPhone] = useState(() => window.matchMedia(QUERY).matches);
    useEffect(() => {
        const media = window.matchMedia(QUERY);
        const change = () => setPhone(media.matches);
        media.addEventListener('change', change);
        return () => media.removeEventListener('change', change);
    }, []);
    useEffect(() => {
        document.body.classList.toggle('phone-body', phone);
        return () => document.body.classList.remove('phone-body');
    }, [phone]);
    return phone;
}

// How each zone appears in the fan, and the order they are fanned in.
const FAN: [title: string, mark: string, short: string][] = [
    ['Your hand', '♠', 'Hand'], ['Showdown', '⚑', 'Show'], ['Album', '▦', 'Album'], ['Strongbox', '▣', 'Box'],
    ['Blank card', '▢', 'Blank'], ['The spread', '♣', 'Spread'], ['Shelves', '▥', 'Shelves'], ['Collections', '❏', 'Stacks'], ['Intake tray', '⤓', 'Intake'], ['Now playing', '▶', 'Playing'], ['The roster', '☰', 'Roster'],
    ["Dealer's shoe", '✚', 'Shoe'], ['Players', '☺', 'Players'], ['Card stock', '▤', 'Stock'], ['Decks', '▥', 'Decks'],
    ['Role cards', '♦', 'Roles'], ['Skill cards', '★', 'Skills'], ['Authors', '✎', 'Authors'], ['Writing desk', '✐', 'Desk'],
    ['Identities', '☻', 'IDs'], ['Books', '▤', 'Books'], ['Mail slot', '✉', 'Mail'], ['Vault', '▣', 'Vault'], ['Chips', '◉', 'Chips'],
    ['Dealt cards', '☷', 'Dealt'], ['Ask a player', '?', 'Ask'], ['Rooms', '⌂', 'Rooms'], ['Access', '⚿', 'Access'], ['Out', '⤫', 'Out'], ['Your seat', '♛', 'Seat'],
];
const place = (title: string) => { const at = FAN.findIndex(f => f[0] === title); return at < 0 ? FAN.length : at; };

interface Found { title: string; el: HTMLElement }

function zonesOn(felt: Element): Found[] {
    return [...felt.querySelectorAll<HTMLElement>('.grid > *')]
        .filter(el => !el.hidden && el.tagName !== 'INPUT')
        .map(el => ({ el, title: el.getAttribute('aria-label') || getComputedStyle(el).gridRowStart || 'Zone' }))
        .sort((a, b) => place(a.title) - place(b.title));
}

export function PhoneNav({ game }: { game: string }) {
    const [zones, setZones] = useState<Found[]>([]);
    // Each game remembers the zone it was left on.
    const [chosen, setChosen] = useState<Record<string, string>>({});
    const nav = useRef<HTMLElement>(null);

    useEffect(() => {
        const felt = document.querySelector('.felt');
        if (!felt) return;
        let waiting = 0;
        const read = () => {
            cancelAnimationFrame(waiting);
            waiting = requestAnimationFrame(() => setZones(old => {
                const found = zonesOn(felt);
                return found.length === old.length && found.every((z, i) => z.el === old[i].el && z.title === old[i].title) ? old : found;
            }));
        };
        read();
        const watch = new MutationObserver(read);
        watch.observe(felt, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
        return () => { watch.disconnect(); cancelAnimationFrame(waiting); };
    }, []);

    const welcome = zones.find(z => z.el.querySelector('.welcome'));
    const active = zones.find(z => z.title === chosen[game]) || welcome || zones[0];
    const go = (title: string) => setChosen(c => ({ ...c, [game]: title }));

    // The zones belong to the games, so the one on show is marked on the element itself.
    useEffect(() => {
        for (const zone of zones) {
            if (zone === active) zone.el.dataset.phone = 'on';
            else delete zone.el.dataset.phone;
        }
        nav.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    });

    // An album or strongbox opens as a zone of its own. On a phone only one zone
    // shows, so go to it when it opens, and back to where it was opened from when it closes.
    const opened = useRef<{ title: string; from?: string } | null>(null);
    useEffect(() => {
        const book = zones.find(z => z.el.classList.contains('album'));
        if (book && opened.current?.title !== book.title) {
            opened.current = { title: book.title, from: opened.current?.from ?? active?.title };
            go(book.title);
        } else if (!book && opened.current) {
            const from = opened.current.from;
            opened.current = null;
            if (from) go(from);
        }
    }, [zones]);

    // Something elsewhere can ask for a zone: picking a card up shows where it can go.
    useEffect(() => {
        const asked = (e: Event) => go((e as CustomEvent).detail);
        window.addEventListener('phone-zone', asked);
        return () => window.removeEventListener('phone-zone', asked);
    });

    // Swipe sideways to the next zone, unless the finger is on something that scrolls sideways itself.
    useEffect(() => {
        const felt = document.querySelector<HTMLElement>('.felt');
        if (!felt || !active) return;
        let from: { x: number; y: number } | null = null;
        const down = (e: TouchEvent) => {
            let el = e.target as HTMLElement | null;
            for (; el && el !== felt; el = el.parentElement) {
                if (el.scrollWidth > el.clientWidth + 4 && getComputedStyle(el).overflowX !== 'visible') return void (from = null);
                if (el.matches('input, textarea, select')) return void (from = null);
            }
            from = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        };
        const up = (e: TouchEvent) => {
            if (!from) return;
            const dx = e.changedTouches[0].clientX - from.x, dy = e.changedTouches[0].clientY - from.y;
            from = null;
            if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
            const next = zones[zones.indexOf(active) + (dx < 0 ? 1 : -1)];
            if (next) go(next.title);
        };
        felt.addEventListener('touchstart', down, { passive: true });
        felt.addEventListener('touchend', up, { passive: true });
        return () => { felt.removeEventListener('touchstart', down); felt.removeEventListener('touchend', up); };
    });

    if (!zones.length) return null;
    return (
        <nav className="zone-fan" aria-label="Zones" ref={nav}>
            {zones.map(zone => {
                const known = FAN[place(zone.title)];
                return (
                    <button key={zone.title} className={zone === active ? 'on' : ''} aria-current={zone === active} aria-label={zone.title} onClick={() => go(zone.title)}>
                        <b aria-hidden="true">{known?.[1] || zone.title[0]}</b>
                        <span>{known?.[2] || zone.title}</span>
                    </button>
                );
            })}
        </nav>
    );
}

// What is held after a tap, and a way to let go of it.
export function HoldingBar() {
    const held = useHeld();
    if (!held) return null;
    return (
        <div className="holding" role="status">
            <span>Holding <strong>{held.label}</strong>. Tap where it goes.</span>
            {held.open && <button onClick={() => { const open = held.open!; hold(null); open(); }}>Open</button>}
            <button onClick={() => hold(null)}>Put back</button>
        </div>
    );
}
