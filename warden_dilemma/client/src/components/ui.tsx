/**
 * The hand-drawn kit: prisoners, cards, speech bubbles, coins.
 */

import { ReactNode } from 'react';
import clsx from 'clsx';

export const STRIPES = ['#e4572e', '#2f80ed', '#27ae60', '#9b51e0', '#f2994a', '#eb5c9b', '#17a2a2', '#8d6e3f'];
export const stripeOf = (slot: number) => STRIPES[slot % STRIPES.length];

export type Mood = 'calm' | 'think' | 'happy' | 'smirk' | 'worried' | 'sealed';

export const ACTION_WORD: Record<string, string> = { C: 'cooperate', D: 'cheat', OPT_OUT: 'walk away' };

/** A prisoner in a striped shirt. Claude players have a boxy head and an antenna. */
/** human: round head. ai (Claude): boxy head, antenna. bot (fixed strategy): wind-up toy with a key. */
export function Prisoner({ color, ai, bot, mood = 'calm', size = 64, className }: {
  color: string; ai?: boolean; bot?: boolean; mood?: Mood; size?: number; className?: string;
}) {
  const id = `s${color.slice(1)}${bot ? 'b' : ai ? 'a' : 'h'}`;
  const mouth = {
    calm: 'M25 33 Q30 35 35 33',
    think: 'M26 34 L34 33',
    happy: 'M23 32 Q30 39 37 32',
    smirk: 'M24 34 Q31 35 37 30',
    worried: 'M24 35 Q27 32 30 35 Q33 38 36 35',
    sealed: 'M26 34 L34 34',
  }[mood];
  return (
    <svg viewBox="0 0 60 84" width={size} height={size * 1.4} className={className} aria-hidden>
      <defs>
        <clipPath id={id}><path d="M15 47 Q30 42 45 47 L50 82 L10 82 Z" /></clipPath>
      </defs>
      {/* shirt */}
      <g clipPath={`url(#${id})`}>
        <rect x="0" y="40" width="60" height="44" fill="#fff" />
        {[48, 58, 68, 78].map((y) => <rect key={y} x="0" y={y} width="60" height="5" fill={color} />)}
      </g>
      <path d="M15 47 Q30 42 45 47 L50 82 L10 82 Z" fill="none" stroke="#222" strokeWidth="2.5" strokeLinejoin="round" />
      {/* arms */}
      <path d="M16 52 Q9 60 12 68" fill="none" stroke="#222" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M44 52 Q51 60 48 68" fill="none" stroke="#222" strokeWidth="2.5" strokeLinecap="round" />
      {/* head */}
      {bot ? (
        <>
          {/* wind-up key */}
          <path d="M30 11 L30 5" stroke="#222" strokeWidth="2.5" strokeLinecap="round" />
          <path d="M22 4 Q26 0 30 4 Q34 0 38 4 Q34 8 30 4 Q26 8 22 4 Z" fill={color} stroke="#222" strokeWidth="2" strokeLinejoin="round" className="origin-[30px_4px] animate-[spin_4s_linear_infinite] motion-reduce:animate-none" />
          <rect x="15" y="11" width="30" height="31" rx="9" fill="#fff" stroke="#222" strokeWidth="2.5" />
          <path d="M15 31 L45 31" stroke="#222" strokeWidth="1.5" strokeDasharray="2 3" />
        </>
      ) : ai ? (
        <>
          <path d="M30 9 L30 3" stroke="#222" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="30" cy="3" r="2.8" fill={color} stroke="#222" strokeWidth="2" />
          <path d="M14 12 Q30 8 46 12 L45 41 Q30 44 15 41 Z" fill="#fff" stroke="#222" strokeWidth="2.5" strokeLinejoin="round" />
        </>
      ) : (
        <path d="M30 9 C41 9 46 17 46 26 C46 36 39 43 30 43 C20 43 14 36 14 26 C14 16 20 9 30 9 Z" fill="#fff" stroke="#222" strokeWidth="2.5" />
      )}
      {/* eyes */}
      <g className={mood === 'think' || mood === 'sealed' ? undefined : 'blink'}>
        {mood === 'sealed' ? (
          <>
            <path d="M21 25 L27 25" stroke="#222" strokeWidth="2.5" strokeLinecap="round" />
            <path d="M33 25 L39 25" stroke="#222" strokeWidth="2.5" strokeLinecap="round" />
          </>
        ) : ai ? (
          <>
            <rect x="21" y={mood === 'think' ? 21 : 22} width="5" height="5" fill="#222" />
            <rect x="34" y={mood === 'think' ? 21 : 22} width="5" height="5" fill="#222" />
          </>
        ) : (
          <>
            <circle cx={mood === 'think' ? 25 : 24} cy={mood === 'think' ? 23 : 25} r="2.6" fill="#222" />
            <circle cx={mood === 'think' ? 38 : 36} cy={mood === 'think' ? 23 : 25} r="2.6" fill="#222" />
          </>
        )}
      </g>
      <path d={mouth} fill="none" stroke="#222" strokeWidth="2.3" strokeLinecap="round" />
    </svg>
  );
}

/** A card: face down, or showing a choice. */
export function Card({ face, size = 44, flip }: { face: 'back' | 'C' | 'D' | 'OPT_OUT'; size?: number; flip?: boolean }) {
  const h = Math.round(size * 1.38);
  const base = 'grid place-items-center border-[2.5px] border-ink rounded-md leading-none shadow-[2px_3px_0_#222]';
  const fs = { fontSize: size * 0.5, width: size, height: h };
  if (face === 'back') {
    return <div className={base} style={{ ...fs, background: 'repeating-linear-gradient(45deg,#ffe14d 0 5px,#fff 5px 10px)' }} />;
  }
  return (
    <div className={clsx(base, flip && 'flipin',
      face === 'C' && 'bg-hi', face === 'D' && 'bg-steel text-white', face === 'OPT_OUT' && 'border-dashed bg-white text-ink-3')} style={fs}>
      {face === 'C' ? 'C' : face === 'D' ? 'D' : '–'}
    </div>
  );
}

export function Bubble({ children, className, tail = 'down', tone = 'white' }: {
  children: ReactNode; className?: string; tail?: 'down' | 'none'; tone?: 'white' | 'hi';
}) {
  return (
    <div className={clsx('pop relative wob px-3 py-1.5 text-[16px] leading-tight', tone === 'hi' ? 'bg-hi' : 'bg-white', className)}>
      {children}
      {tail === 'down' && (
        <svg className="absolute -bottom-[11px] left-5" width="16" height="12" viewBox="0 0 16 12" aria-hidden>
          <path d="M1 0 L6 11 L13 0" fill={tone === 'hi' ? '#ffe14d' : '#fff'} stroke="#222" strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M0 0 L15 0" stroke={tone === 'hi' ? '#ffe14d' : '#fff'} strokeWidth="3" />
        </svg>
      )}
    </div>
  );
}

export function Coin({ size = 20, className, children }: { size?: number; className?: string; children?: ReactNode }) {
  return (
    <span className={clsx('inline-grid place-items-center rounded-full border-[2.5px] border-ink bg-hi text-[13px] leading-none', className)}
      style={{ width: size, height: size }}>{children}</span>
  );
}

export function Logo() {
  return (
    <span className="relative inline-flex items-end">
      <Prisoner color="#e4572e" size={22} />
      <Prisoner color="#2f80ed" ai size={22} className="-ml-1.5" />
    </span>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <div className="mx-auto grid min-h-[60vh] max-w-md place-items-center px-5 text-center">{children}</div>;
}

export function Loading({ label }: { label: string }) {
  return (
    <Centered>
      <div className="flex flex-col items-center gap-2">
        <div className="bob"><Prisoner color="#2f80ed" mood="think" size={58} /></div>
        <p className="text-[20px] text-ink-2">{label}<span className="dot1">.</span><span className="dot2">.</span><span className="dot3">.</span></p>
      </div>
    </Centered>
  );
}

export function ErrorCard({ message, onHome }: { message: string; onHome: () => void }) {
  return (
    <Centered>
      <div className="flex flex-col items-center gap-3">
        <Prisoner color="#e4572e" mood="worried" size={58} />
        <h2 className="text-[28px]">Hm, that didn&rsquo;t work.</h2>
        <p className="text-ink-2">{message}</p>
        <button className="hbtn mt-2" onClick={onHome}>back home</button>
      </div>
    </Centered>
  );
}

/**
 * The payoff "machine": for each number of other players who cooperate,
 * what cooperating and cheating pay you.
 */
/** A tiny card for history strips: yellow C, dark D, dashed walk-away, dotted not yet played. */
export function Pip({ face, size = 12, title }: { face?: string; size?: number; title?: string }) {
  return (
    <span title={title} aria-label={title}
      className={clsx('inline-block shrink-0 rounded-[3px] border-[1.5px] border-ink',
        face === 'C' && 'bg-hi', face === 'D' && 'bg-steel', face === 'OPT_OUT' && 'border-dashed bg-white',
        !face && 'border-dotted border-ink-4 bg-transparent')}
      style={{ width: size, height: Math.round(size * 1.35) }} />
  );
}

/**
 * The payoffs as situations: one row per way the others can play (their cards
 * on the left), with two bars for what you get if you cooperate or cheat.
 * Underneath, the dilemma in one line, worked out from the numbers.
 */
export function PayoffMachine({ matrix, highlight, compact }: {
  matrix: { cooperate: number[]; defect: number[]; optOut: number };
  highlight?: { action: string; others: number };
  compact?: boolean;
}) {
  const n = matrix.cooperate.length; // rows: 0..n-1 others cooperate
  const all = [...matrix.cooperate, ...matrix.defect, matrix.optOut];
  const lo = Math.min(0, ...all);
  const hi = Math.max(1, ...all);
  const width = (v: number) => `${Math.max(6, ((v - lo) / (hi - lo)) * 100)}%`;
  const gains = matrix.defect.map((d, k) => d - matrix.cooperate[k]);
  const minGain = Math.min(...gains);
  const maxGain = Math.max(...gains);
  const allC = matrix.cooperate[n - 1];
  const allD = matrix.defect[0];
  const sign = (v: number) => (v >= 0 ? `+${v}` : `${v}`);
  const pip = compact ? 10 : 13;
  const rows = Array.from({ length: n }, (_, i) => n - 1 - i); // most cooperation first

  const bar = (v: number, on: boolean, dark: boolean) => (
    <div className="flex items-center gap-1.5">
      <div className="relative h-[18px] flex-1">
        <div className={clsx('absolute inset-y-0 left-0 rounded-[5px] border-2 border-ink transition-all', dark ? 'bg-steel' : 'bg-hi', on && 'wiggle ring-2 ring-ink ring-offset-1')}
          style={{ width: width(v) }} />
      </div>
      <span className={clsx('w-8 text-right tabular-nums', compact ? 'text-[16px]' : 'text-[18px]', on && 'scribble')}>{sign(v)}</span>
    </div>
  );

  return (
    <div>
      <div className={clsx('mb-1 flex items-center gap-3 text-ink-3', compact ? 'text-[13px]' : 'text-[15px]')}>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-3.5 rounded-sm border-[1.5px] border-ink bg-hi" />you cooperate</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-3.5 rounded-sm border-[1.5px] border-ink bg-steel" />you cheat</span>
      </div>
      <div className={clsx('mb-1 text-ink-3', compact ? 'text-[13px]' : 'text-[15px]')}>if the others play these cards, you get:</div>
      <div className="space-y-1.5">
        {rows.map((k) => {
          const here = highlight?.others === k && (highlight.action === 'C' || highlight.action === 'D');
          return (
            <div key={k} className={clsx('grid items-center gap-x-3 rounded-lg px-1.5 py-1', here && 'bg-hi-soft outline outline-2 outline-ink')}
              style={{ gridTemplateColumns: 'auto 1fr' }}>
              <span className="flex gap-[3px]" title={`${k} of the others cooperate`}>
                {Array.from({ length: n - 1 }, (_, j) => <Pip key={j} face={j < k ? 'C' : 'D'} size={pip} />)}
                {n === 1 && <span className="text-ink-3">alone</span>}
              </span>
              <div className="space-y-0.5">
                {bar(matrix.cooperate[k], here && highlight?.action === 'C', false)}
                {bar(matrix.defect[k], here && highlight?.action === 'D', true)}
              </div>
            </div>
          );
        })}
      </div>
      <p className={clsx('mt-3 leading-snug text-ink-2', compact ? 'text-[15px]' : 'text-[17px]')}>
        {minGain > 0
          ? <>Cheating always pays <b className="font-normal scribble">{minGain === maxGain ? sign(minGain) : `${sign(minGain)} to ${sign(maxGain)}`}</b> more,
              whatever the others do. But if everyone cooperates you each get {sign(allC)}; if everyone cheats, {sign(allD)}.</>
          : <>Everyone cooperating gets you {sign(allC)}; everyone cheating, {sign(allD)}.</>}
        {' '}Or <span className={clsx(highlight?.action === 'OPT_OUT' && 'bg-ink px-1 text-hi')}>walk away for {sign(matrix.optOut)}</span>.
      </p>
    </div>
  );
}
