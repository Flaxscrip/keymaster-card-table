// The faces of every card on the table. These only draw; what a tap or a
// drop does is decided by whoever places the card.
import { CSSProperties, ReactNode } from 'react';
import { Crest, WaxSeal, shortDid, suitColor } from './crest';
import type { Contact, CredCard, IdCard } from './game';

export function when(iso?: string): string {
    if (!iso) return '';
    const date = new Date(iso);
    return isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

export function day(iso?: string): string {
    if (!iso) return '';
    const date = new Date(iso);
    return isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function claimsOf(vc: any): [string, string][] {
    const subject = vc?.credentialSubject || {};
    return Object.entries(subject)
        .filter(([key]) => key !== 'id')
        .map(([key, value]) => [key, typeof value === 'object' ? JSON.stringify(value) : String(value)]);
}

interface CardProps {
    className?: string;
    style?: CSSProperties;
    onClick?: () => void;
    label: string;
    children: ReactNode;
    drag?: { type: string; value: string };
    onDropCard?: (type: string, value: string) => void;
    accepts?: string[];
}

// A card that can be tapped, dragged with a mouse, or dropped onto.
export function Card({ className = '', style, onClick, label, children, drag, onDropCard, accepts }: CardProps) {
    return (
        <div
            className={`card ${className}`}
            style={style}
            role={onClick ? 'button' : undefined}
            tabIndex={onClick ? 0 : undefined}
            aria-label={label}
            onClick={onClick}
            onKeyDown={e => {
                if (onClick && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    onClick();
                }
            }}
            draggable={!!drag}
            onDragStart={drag ? e => {
                e.dataTransfer.setData(`card/${drag.type}`, drag.value);
                e.dataTransfer.effectAllowed = 'move';
            } : undefined}
            {...dropProps(accepts, onDropCard)}
        >
            {children}
        </div>
    );
}

export function dropProps(accepts?: string[], onDropCard?: (type: string, value: string) => void) {
    if (!accepts || !onDropCard) return {};
    const match = (e: React.DragEvent) => accepts.find(type => e.dataTransfer.types.includes(`card/${type}`));
    return {
        onDragOver: (e: React.DragEvent) => {
            if (match(e)) {
                e.preventDefault();
                e.currentTarget.classList.add('drop-ready');
            }
        },
        onDragLeave: (e: React.DragEvent) => e.currentTarget.classList.remove('drop-ready'),
        onDrop: (e: React.DragEvent) => {
            e.currentTarget.classList.remove('drop-ready');
            const type = match(e);
            if (type) {
                e.preventDefault();
                onDropCard(type, e.dataTransfer.getData(`card/${type}`));
            }
        },
    };
}

export function Portrait({ did, avatarUrl, size }: { did: string; avatarUrl?: string; size: number }) {
    if (!avatarUrl) return <Crest did={did} size={size} />;
    return (
        <div className="portrait" style={{ width: size, height: size }}>
            <img src={avatarUrl} alt="" />
            <div className="corner-seal"><Crest did={did} size={Math.round(size * 0.36)} seal /></div>
        </div>
    );
}

export function IdentityFace({ id }: { id: IdCard }) {
    const letter = id.name.charAt(0).toUpperCase();
    return (
        <div className="face identity">
            <span className="pip top">{letter}</span>
            <div className="centre"><Portrait did={id.did} avatarUrl={id.avatarUrl} size={100} /></div>
            <span className="name">{id.name}</span>
            {id.away && <span className="away-tag">Not at this node</span>}
            <span className="pip bottom">{letter}</span>
        </div>
    );
}

export function IdentityBack({ id, children }: { id: IdCard; children?: ReactNode }) {
    return (
        <div className="face sheet">
            <div className="sheet-head">
                <strong>{id.name}</strong>
                {id.current && <span className="live" title="Seated">Seated</span>}
            </div>
            <dl>
                <dt>DID</dt><dd className="mono" title={id.did}>{shortDid(id.did)}</dd>
                <dt>Registry</dt><dd>{id.registry}</dd>
                <dt>Keys</dt><dd>version {id.version}</dd>
                <dt>Since</dt><dd>{when(id.created)}</dd>
            </dl>
            <div className="actions">{children}</div>
        </div>
    );
}

export function CredentialFace({ card, issuerName }: { card: CredCard; issuerName: string }) {
    const claims = claimsOf(card.vc);
    const color = suitColor(card.schemaDid);
    return (
        <div className={`face credential ${card.expired ? 'expired' : ''}`}>
            <div className="band" style={{ background: color }}>{card.suit}</div>
            {card.pinned && <span className={`pin-mark ${card.pinned}`} title={`Pinned face ${card.pinned} on your identity`} />}
            <dl className="claims">
                {claims.slice(0, 4).map(([key, value]) => (
                    <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
                ))}
                {claims.length > 4 && <div className="more">and {claims.length - 4} more</div>}
                {claims.length === 0 && <div className="more">No claims</div>}
            </dl>
            <div className="issuer">
                <div>
                    <span className="hint">Issued by</span>
                    <strong>{issuerName || shortDid(card.vc.issuer)}</strong>
                    {card.vc.validUntil && <span className="hint">Until {when(card.vc.validUntil)}</span>}
                </div>
                <WaxSeal did={card.vc.issuer} broken={card.revoked} />
            </div>
            {card.revoked && <div className="stamp">Revoked</div>}
            {!card.revoked && card.expired && <div className="stamp grey">Expired</div>}
        </div>
    );
}

export function CredentialBack({ card, issuerName, children }: { card: CredCard; issuerName: string; children?: ReactNode }) {
    const proof = Array.isArray(card.vc.proof) ? card.vc.proof[0] : card.vc.proof;
    return (
        <div className="face sheet">
            <div className="sheet-head"><strong>{card.suit}</strong></div>
            <dl>
                <dt>Card DID</dt><dd className="mono" title={card.did}>{shortDid(card.did)}</dd>
                <dt>Issuer</dt><dd title={card.vc.issuer}>{issuerName || shortDid(card.vc.issuer)}</dd>
                <dt>Issued</dt><dd>{when(card.vc.validFrom)}</dd>
                <dt>Signature</dt>
                <dd className={card.revoked ? 'bad' : proof ? 'good' : ''}>{card.revoked ? 'Revoked' : proof ? 'Signed' : 'None'}</dd>
            </dl>
            <div className="actions">{children}</div>
        </div>
    );
}

export function CardBack({ suit, badge }: { suit?: string; badge?: string }) {
    return (
        <div className="face back">
            {suit && <div className="band" style={{ background: suit }} />}
            <div className="back-frame"><div className="back-diamond" /></div>
            {badge && <span className="counter">{badge}</span>}
        </div>
    );
}

export function CallingCard({ contact, onClick, onDropCard, selected }: {
    contact: Contact;
    onClick?: () => void;
    onDropCard?: (type: string, value: string) => void;
    selected?: boolean;
}) {
    return (
        <Card
            className={`calling ${selected ? 'selected' : ''}`}
            label={`${contact.name}, contact`}
            onClick={onClick}
            drag={{ type: 'contact', value: contact.did }}
            accepts={['contact']}
            onDropCard={onDropCard}
        >
            <Portrait did={contact.did} avatarUrl={contact.avatarUrl} size={34} />
            <div className="calling-text">
                <strong>{contact.name}</strong>
                <span>{shortDid(contact.did)}</span>
            </div>
        </Card>
    );
}

// A card that turns over. `flipped` shows the back.
export function Flip({ flipped, front, back, className = '' }: { flipped: boolean; front: ReactNode; back: ReactNode; className?: string }) {
    return (
        <div className={`flip ${flipped ? 'flipped' : ''} ${className}`}>
            <div className="flip-inner">
                <div className="flip-side">{front}</div>
                <div className="flip-side flip-back">{back}</div>
            </div>
        </div>
    );
}
