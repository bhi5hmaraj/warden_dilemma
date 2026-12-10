/**
 * Results: final standings, cooperation by round, every choice, every message.
 */

import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';

import { apiService } from '../services/api.service';
import { ACTION_WORD, Card, ErrorCard, Loading, Prisoner, stripeOf } from '../components/ui';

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

  useEffect(() => {
    let tries = 0;
    const load = async () => {
      try {
        const d = await apiService.getExperimentResults(experimentId!);
        // The result is saved as the game ends; retry briefly if we got here first.
        if (!d.result && tries++ < 5) { setTimeout(load, 1000); return; }
        setData(d);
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
              <Prisoner color={stripeOf(slotOf(p.id))} ai={p.type !== 'human'} mood={p.score === top ? 'happy' : 'calm'} size={i === 0 ? 64 : 50} />
            </span>
            <span className="text-[19px]">{p.name}</span>
            <span className="text-[26px] leading-none">{p.score}</span>
          </div>
        ))}
      </div>

      <p className="mt-8 text-center text-[22px]">
        {result.rounds.length} rounds · they cooperated <span className="scribble">{rate}%</span> of the time · {result.chat.length} private messages
      </p>

      {byRound.length > 1 && (
        <section className="mx-auto mt-8 max-w-xl">
          <h2 className="text-[24px]">trust, round by round</h2>
          <svg viewBox={`0 0 ${byRound.length * 40} 110`} className="mt-2 w-full" role="img" aria-label="Share who cooperated in each round">
            <path d={`M0 102 ${byRound.map((r, i) => `L${i * 40 + 20} ${100 - r * 90}`).join(' ')} L${byRound.length * 40} 102`} fill="#fff4b8" stroke="none" />
            <path d={byRound.map((r, i) => `${i ? 'L' : 'M'}${i * 40 + 20} ${100 - r * 90}`).join(' ')} fill="none" stroke="#222" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
            {byRound.map((r, i) => <circle key={i} cx={i * 40 + 20} cy={100 - r * 90} r="4" fill="#ffe14d" stroke="#222" strokeWidth="2" />)}
            <path d={`M0 102 L${byRound.length * 40} 102`} stroke="#222" strokeWidth="2.5" />
          </svg>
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
          <h2 className="text-[24px]">everything they said</h2>
          <div className="mt-2 rounded-lg border-2 border-dashed border-ink-4 bg-[#f7f7f3] px-4 py-3 font-log text-[20px] leading-[1.2] text-ink-2">
            {result.chat.map((m, i) => (
              <div key={i}>
                <span className="text-ink-4">r{m.round}</span> <span style={{ color: stripeOf(slotOf(m.from)) }}>{name(m.from)}</span>
                <span className="text-ink-4"> → </span>{name(m.to)}: {m.content}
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
