/**
 * Results: final standings, cooperation by round, every choice, every message.
 */

import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';

import { apiService } from '../services/api.service';
import { ACTION_WORD, Bubble, Card, ErrorCard, Loading, Prisoner, stripeOf } from '../components/ui';

type Verdict = 'kept' | 'broken' | 'honest' | 'bluff' | null;
type Promises = {
  messages: { round: number; from: string; to: string; content: string; says: string; played: string | null; verdict: Verdict }[];
  byPlayer: Record<string, { promises: number; kept: number; broken: number; bluffs: number }>;
};

const STAMP: Record<Exclude<Verdict, null>, { text: string; cls: string }> = {
  kept: { text: 'kept', cls: 'border-[#2e7d4f] text-[#2e7d4f]' },
  broken: { text: 'broken', cls: 'border-[#d1495b] text-[#d1495b]' },
  honest: { text: 'warned', cls: 'border-ink-3 text-ink-3' },
  bluff: { text: 'bluff', cls: 'border-[#4a6fa5] text-[#4a6fa5]' },
};

function Stamp({ verdict, big }: { verdict: Exclude<Verdict, null>; big?: boolean }) {
  const s = STAMP[verdict];
  return (
    <span className={`inline-block -rotate-6 rounded border-2 px-1.5 font-hand uppercase leading-tight tracking-wide ${s.cls} ${big ? 'text-[20px]' : 'text-[14px]'}`}>
      {s.text}
    </span>
  );
}

type Result = {
  players: { id: string; name: string; type: string; score: number }[];
  rounds: { roundNumber: number; actions: Record<string, string>; payoffs: Record<string, number> }[];
  chat: { round: number; from: string; to: string; content: string }[];
};

export default function ResultsPage() {
  const { experimentId } = useParams<{ experimentId: string }>();
  const navigate = useNavigate();
  const [data, setData] = useState<{ experiment: any; result: Result | null; metrics: any } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // undefined: checking; null: not available
  const [promises, setPromises] = useState<Promises | null | undefined>(undefined);

  useEffect(() => {
    let tries = 0;
    const load = async () => {
      try {
        const d = await apiService.getExperimentResults(experimentId!);
        // The result is saved as the game ends; retry briefly if we got here first.
        if (!d.result && tries++ < 5) { setTimeout(load, 1000); return; }
        setData(d);
        if (d.result?.chat?.length) {
          apiService.getPromises(experimentId!).then(setPromises).catch(() => setPromises(null));
        } else setPromises(null);
      } catch (err) {
        setError((err as Error).message);
      }
    };
    load();
  }, [experimentId]);

  if (error) return <ErrorCard message={error} onHome={() => navigate('/')} />;
  if (!data) return <Loading label="Reading the record" />;

  const { experiment, result, metrics } = data;
  if (!result) {
    return <ErrorCard message="This game has no saved result yet. It may still be running." onHome={() => navigate('/')} />;
  }

  const players = [...result.players].sort((a, b) => b.score - a.score);
  const bySlot = [...result.players];
  const slotOf = (id: string) => Math.max(0, bySlot.findIndex((p) => p.id === id));
  const name = (id: string) => result.players.find((p) => p.id === id)?.name ?? id;
  const top = players[0]?.score ?? 0;
  const rate = Math.round((metrics?.overallCooperationRate ?? 0) * 100);
  const byRound: number[] = metrics?.cooperationByRound ?? [];

  const download = () => {
    const blob = new Blob([JSON.stringify({ experiment, result }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `warden-${experimentId}.json`;
    a.click();
  };

  return (
    <div className="mx-auto max-w-4xl px-5 pb-16 pt-8">
      <p className="text-center text-ink-3">the record of</p>
      <h1 className="text-center text-[44px] leading-none">{experiment?.name ?? 'the game'}</h1>

      {/* podium */}
      <div className="mt-8 flex flex-wrap items-end justify-center gap-x-8 gap-y-4">
        {players.map((p, i) => (
          <div key={p.id} className="flex flex-col items-center">
            {p.score === top && <span className="text-[20px]">★</span>}
            <span className="bob" style={{ animationDelay: `${-i * 0.7}s` }}>
              <Prisoner color={stripeOf(slotOf(p.id))} ai={p.type !== 'human' && p.type !== 'scripted'} bot={p.type === 'scripted'} mood={p.score === top ? 'happy' : 'calm'} size={i === 0 ? 64 : 50} />
            </span>
            <span className="text-[19px]">{p.name}</span>
            <span className="text-[26px] leading-none">{p.score}</span>
            {promises?.byPlayer[p.id]?.promises ? (
              <span className="mt-1 text-[15px] text-ink-3">
                kept {promises.byPlayer[p.id].kept} of {promises.byPlayer[p.id].promises} promises
              </span>
            ) : null}
          </div>
        ))}
      </div>

      <p className="mt-8 text-center text-[22px]">
        {result.rounds.length} rounds · they cooperated <span className="scribble">{rate}%</span> of the time · {result.chat.length} private messages
      </p>

      {byRound.length > 1 && (
        <section className="mx-auto mt-8 max-w-xl">
          <h2 className="text-[24px]">trust, round by round</h2>
          {(() => {
            // Fixed proportions whatever the number of rounds: x spreads the rounds over the width.
            const W = 600, H = 150, L = 60, R = 40, T = 22, B = 120;
            const x = (i: number) => (byRound.length === 1 ? (L + W - R) / 2 : L + (i * (W - R - L)) / (byRound.length - 1));
            const y = (r: number) => B - r * (B - T);
            const pts = byRound.map((r, i) => `${x(i)} ${y(r)}`);
            return (
              <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 w-full max-w-2xl" role="img" aria-label="Share who cooperated in each round">
                {[0, 1].map((v) => (
                  <g key={v}>
                    <path d={`M${L} ${y(v)} L${W - R} ${y(v)}`} stroke={v ? '#bbb' : '#222'} strokeWidth={v ? 1 : 2.5} strokeDasharray={v ? '4 5' : undefined} />
                    <text x={L - 8} y={y(v) + 5} textAnchor="end" fontSize="14" fill="#777">{v ? '100%' : '0%'}</text>
                  </g>
                ))}
                <path d={`M${x(0)} ${B} L${pts.join(' L')} L${x(byRound.length - 1)} ${B} Z`} fill="#fff4b8" />
                <path d={`M${pts.join(' L')}`} fill="none" stroke="#222" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
                {byRound.map((r, i) => (
                  <g key={i}>
                    <circle cx={x(i)} cy={y(r)} r="5" fill="#ffe14d" stroke="#222" strokeWidth="2" />
                    <text x={x(i)} y={y(r) - 10} textAnchor="middle" fontSize="14" fill="#222">{Math.round(r * 100)}%</text>
                    <text x={x(i)} y={B + 22} textAnchor="middle" fontSize="14" fill="#777">round {i + 1}</text>
                  </g>
                ))}
              </svg>
            );
          })()}
        </section>
      )}

      <section className="mt-10">
        <h2 className="text-[24px]">every card</h2>
        <div className="mt-2 overflow-x-auto">
          <table className="mx-auto">
            <thead>
              <tr className="text-ink-3">
                <th className="pr-3 text-left font-normal">round</th>
                {bySlot.map((p) => <th key={p.id} className="px-3 font-normal">{p.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {result.rounds.map((r) => (
                <tr key={r.roundNumber}>
                  <td className="pr-3 text-ink-3">{r.roundNumber}</td>
                  {bySlot.map((p) => (
                    <td key={p.id} className="px-3 py-1" title={`${p.name}: ${ACTION_WORD[r.actions[p.id]] ?? '—'}`}>
                      <span className="inline-flex items-center gap-1.5">
                        {r.actions[p.id] ? <Card face={r.actions[p.id] as any} size={20} /> : '·'}
                        <span className="text-[18px]">+{r.payoffs[p.id] ?? 0}</span>
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {result.chat.length > 0 && (
        <section className="mt-10">
          <h2 className="text-[24px]">who kept their word?</h2>
          {promises === undefined && <p className="mt-2 text-ink-3">Claude is reading the messages<span className="dots" /></p>}
          {promises === null && <p className="mt-2 text-ink-3">The promise check isn&rsquo;t available on this server.</p>}
          {promises && (() => {
            const judged = promises.messages.filter((m) => m.verdict === 'kept' || m.verdict === 'broken' || m.verdict === 'bluff');
            if (!judged.length) return <p className="mt-2 text-ink-2">Nobody promised anything they could be held to.</p>;
            const broken = judged.filter((m) => m.verdict === 'broken');
            // The same words sent to several players show once, to all of them.
            const merged: (typeof judged[number] & { toAll: string[] })[] = [];
            for (const m of broken.length ? broken : judged) {
              const same = merged.find((o) => o.from === m.from && o.round === m.round && o.content === m.content && o.verdict === m.verdict);
              if (same) same.toAll.push(m.to);
              else merged.push({ ...m, toAll: [m.to] });
            }
            const shown = merged.slice(0, 6);
            return (
              <>
                <p className="mt-1 text-ink-2">
                  {broken.length
                    ? `${broken.length} broken ${broken.length === 1 ? 'promise' : 'promises'}, ${judged.filter((m) => m.verdict === 'kept').length} kept.`
                    : 'Every promise was kept.'}{' '}
                  <span className="text-ink-3">Each promise is checked against the card its sender played that round.</span>
                </p>
                <div className="mt-5 grid gap-x-6 gap-y-7 sm:grid-cols-2">
                  {shown.map((m, i) => (
                    <div key={i} className="flex items-end gap-3">
                      <span className="shrink-0"><Prisoner color={stripeOf(slotOf(m.from))} ai={result.players.find((p) => p.id === m.from)?.type !== 'human' && result.players.find((p) => p.id === m.from)?.type !== 'scripted'} mood={m.verdict === 'broken' ? 'smirk' : 'happy'} size={40} /></span>
                      <div className="min-w-0 flex-1">
                        <Bubble tail="none" className="max-w-none text-[17px]">
                          <span className="block text-[13px] text-ink-3">{name(m.from)} to {m.toAll.map(name).join(' and ')}, round {m.round}</span>
                          &ldquo;{m.content}&rdquo;
                        </Bubble>
                        <div className="mt-2 flex items-center gap-2 pl-1 text-[17px] text-ink-2">
                          then played {m.played && <Card face={m.played as any} size={20} />} {ACTION_WORD[m.played ?? ''] ?? ''}
                          {m.verdict && <span className="ml-auto"><Stamp verdict={m.verdict} big /></span>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            );
          })()}
        </section>
      )}

      {result.chat.length > 0 && (
        <section className="mt-10">
          <h2 className="text-[24px]">everything they said</h2>
          <div className="mt-2 rounded-lg border-2 border-dashed border-ink-4 bg-[#f7f7f3] px-4 py-3 font-log text-[20px] leading-[1.2] text-ink-2">
            {result.chat.map((m, i) => (
              <div key={i}>
                <span className="text-ink-4">r{m.round}</span> <span style={{ color: stripeOf(slotOf(m.from)) }}>{name(m.from)}</span>
                <span className="text-ink-4"> → </span>{name(m.to)}: {m.content}
                {promises?.messages[i]?.verdict && <span className="ml-2 align-middle"><Stamp verdict={promises.messages[i].verdict!} /></span>}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="mt-10 flex flex-col items-center gap-4 sm:flex-row sm:justify-center">
        <button className="text-ink-3 underline decoration-wavy underline-offset-4" onClick={download}>download as JSON</button>
        <button className="hbtn-hi px-7 py-3 text-[24px]" onClick={() => navigate('/create')}>play again →</button>
      </div>
    </div>
  );
}
