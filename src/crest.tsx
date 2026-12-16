// A crest is drawn from a DID and nothing else, so the same identity always
// gets the same picture and no two identities share one.

export function hash(text: string): number {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function sequence(seed: number): () => number {
    let s = seed || 1;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

const INKS = ['#854f0b', '#3c3489', '#0f6e56', '#993556', '#185fa5', '#a32d2d', '#3b6d11', '#5f5e5a'];
const TINTS = ['#ba7517', '#7f77dd', '#1d9e75', '#d4537e', '#378add', '#e24b4a', '#639922', '#888780'];

export const SUITS = ['#0f6e56', '#534ab7', '#854f0b', '#993556', '#185fa5', '#a32d2d', '#3b6d11', '#444441'];

export function suitColor(schemaDid: string): string {
    return SUITS[hash(schemaDid || 'none') % SUITS.length];
}

export function shortDid(did: string): string {
    if (!did) return '';
    const tail = did.split(':').pop() || did;
    return tail.length > 12 ? `${tail.slice(0, 5)}…${tail.slice(-5)}` : tail;
}

export function Crest({ did, size = 96, seal = false }: { did: string; size?: number; seal?: boolean }) {
    const next = sequence(hash(did));
    const ink = INKS[Math.floor(next() * INKS.length)];
    const tint = TINTS[Math.floor(next() * TINTS.length)];
    const accent = INKS[Math.floor(next() * INKS.length)];
    const points = 3 + Math.floor(next() * 6);
    const dots = 2 + Math.floor(next() * 5);
    const reach = 30 + Math.floor(next() * 10);
    const width = 6 + Math.floor(next() * 7);
    const twist = Math.floor(next() * 60);
    const centre = Math.floor(next() * 3);
    const doubleRing = next() > 0.5;

    const rays = Array.from({ length: points }, (_, i) => (
        <path key={i} d={`M0 ${-reach} L${width} -9 L${-width} -9 Z`} fill={tint} transform={`rotate(${(360 / points) * i})`} />
    ));
    const beads = Array.from({ length: dots }, (_, i) => (
        <circle key={i} cx={0} cy={-22} r={3.6} fill={accent} transform={`rotate(${twist + (360 / dots) * i})`} />
    ));

    return (
        <svg className="crest" width={size} height={size} viewBox="-50 -50 100 100" aria-hidden="true">
            {seal && <circle r={49} fill="#f6efdc" />}
            <circle r={46} fill="none" stroke={ink} strokeWidth={seal ? 3 : 1.5} />
            {doubleRing && <circle r={41} fill="none" stroke={ink} strokeWidth={0.8} />}
            {rays}
            {beads}
            {centre === 0 && <circle r={8} fill={ink} />}
            {centre === 1 && <rect x={-7} y={-7} width={14} height={14} fill={ink} transform="rotate(45)" />}
            {centre === 2 && <circle r={8} fill="none" stroke={ink} strokeWidth={4} />}
        </svg>
    );
}

// The issuer's crest pressed into wax.
export function WaxSeal({ did, size = 44, broken = false }: { did: string; size?: number; broken?: boolean }) {
    const next = sequence(hash(did));
    const points = 3 + Math.floor(next() * 6);
    const rays = Array.from({ length: points }, (_, i) => (
        <path key={i} d="M0 -30 L8 -8 L-8 -8 Z" fill="#f7c1c1" transform={`rotate(${(360 / points) * i})`} />
    ));
    return (
        <svg className="wax" width={size} height={size} viewBox="-50 -50 100 100" aria-hidden="true">
            <circle r={48} fill={broken ? '#888780' : '#a32d2d'} />
            <circle r={38} fill="none" stroke="#f7c1c1" strokeWidth={1.5} />
            {rays}
            <circle r={6} fill="#f7c1c1" />
        </svg>
    );
}
