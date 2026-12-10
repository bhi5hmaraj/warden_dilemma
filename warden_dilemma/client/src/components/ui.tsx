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
export function PayoffMachine({ matrix, highlight, compact }: {
  matrix: { cooperate: number[]; defect: number[]; optOut: number };
  highlight?: { action: string; others: number };
  compact?: boolean;
}) {
  const n = matrix.cooperate.length;
  const hit = (a: string, k: number) => highlight?.action === a && highlight.others === k;
  const cell = (v: number, k: number, on: boolean, dark?: boolean) => (
    <td key={k} className={clsx('border-y-[2.5px] border-ink p-1 text-center', k === n - 1 && 'rounded-r-lg border-r-[2.5px]')}>
      <span className={clsx('inline-grid place-items-center rounded-md py-0.5', compact ? 'min-w-[1.9rem] px-1 text-[18px]' : 'min-w-[2.4rem] px-1.5 text-[20px]',
        on ? 'wiggle bg-ink text-hi' : dark ? 'text-white' : '')}>+{v}</span>
    </td>
  );
  return (
    <div className="overflow-x-auto">
      <table className={clsx('w-full border-separate', compact ? 'min-w-0' : 'min-w-[280px]')} style={{ borderSpacing: 0 }}>
        <thead>
          <tr>
            <th className="pb-1 pr-2 text-left text-[15px] font-normal leading-tight text-ink-3">others who cooperate:</th>
            {Array.from({ length: n }, (_, k) => <th key={k} className="pb-1 text-center text-[18px] font-normal text-ink-3">{k}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="bg-hi">
            <th className={clsx('rounded-l-lg border-y-[2.5px] border-l-[2.5px] border-ink py-1 pl-3 pr-2 text-left font-normal', compact ? 'whitespace-nowrap text-[17px]' : 'text-[20px]')}>{compact ? 'cooperate' : 'you cooperate'}</th>
            {matrix.cooperate.map((v, k) => cell(v, k, hit('C', k)))}
          </tr>
          <tr><td className="h-2" colSpan={n + 1} /></tr>
          <tr className="bg-steel text-white">
            <th className={clsx('rounded-l-lg border-y-[2.5px] border-l-[2.5px] border-ink py-1 pl-3 pr-2 text-left font-normal', compact ? 'whitespace-nowrap text-[17px]' : 'text-[20px]')}>{compact ? 'cheat' : 'you cheat'}</th>
            {matrix.defect.map((v, k) => cell(v, k, hit('D', k), true))}
          </tr>
        </tbody>
      </table>
      <p className={clsx('mt-2 text-ink-3', compact ? 'text-[15px]' : 'text-[16px]')}>
        or walk away for <span className={clsx('px-1', highlight?.action === 'OPT_OUT' && 'bg-ink text-hi')}>+{matrix.optOut}</span>, whatever the others do.
      </p>
    </div>
  );
}
