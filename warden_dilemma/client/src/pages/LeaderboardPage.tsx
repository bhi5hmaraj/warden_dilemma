/**
 * Leaderboard: Claude models against the classic fixed strategies, from the
 * tournament in agents/src/tournament.ts (client/src/data/leaderboard.json).
 */

import { Link } from 'react-router-dom';
import board from '../data/leaderboard.json';
import { Bubble, Card, Prisoner, STRIPES } from '../components/ui';

type Row = {
  id: string; name: string; kind: 'claude' | 'strategy'; games: number; rounds: number; points: number;
  pointsPerRound: number; winRate: number; cooperation: number; promises: number; kept: number; broken: number;
};
type Game = {
  experimentId: string; lineup: string[]; rounds: number; scores: number[]; moves: string[][];
  brokenQuotes: { seat: number; round: number; content: string }[];
};

const data = board as unknown as { generatedAt: string | null; roundsPerGame: number; contestants: { id: string; name: string; kind: string }[]; table: Row[]; games: Game[] };

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  const w = max > 0 ? Math.max(2, (value / max) * 100) : 0;
  return (
    <span className="flex items-center gap-2" title={label}>
      <span className="relative h-3.5 w-24 overflow-hidden rounded-full border-2 border-ink sm:w-32">
        <span className="absolute inset-y-0 left-0 bg-hi" style={{ width: `${w}%` }} />
      </span>
      <span className="tabular-nums">{label}</span>
    </span>
  );
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

export default function LeaderboardPage() {
  const rows = data.table;
  const colorOf = (id: string) => STRIPES[Math.max(0, data.contestants.findIndex((c) => c.id === id)) % STRIPES.length];
  const nameOf = (id: string) => data.contestants.find((c) => c.id === id)?.name ?? id;
  const maxPts = Math.max(0, ...rows.map((r) => r.pointsPerRound));
  const quotes = data.games.flatMap((g) => g.brokenQuotes.map((q) => ({ ...q, who: g.lineup[q.seat], game: g }))).slice(0, 8);

  return (
    <div className="mx-auto max-w-5xl px-5 pb-16 pt-8">
      <h1 className="text-[44px] leading-none">the leaderboard</h1>
      <p className="mt-2 max-w-2xl text-ink-2">
        Claude against the classic strategies of the iterated prisoner&rsquo;s dilemma. Every three-player lineup with at
        least one Claude seat plays {data.roundsPerGame || 'a few'} rounds with fixed payoffs, and Claude may talk to anyone
        in private between rounds. The fixed strategies only state their rule.
      </p>

      {rows.length === 0 ? (
        <p className="mt-10 text-ink-3">No tournament has been run yet.</p>
      ) : (
        <>
          <div className="mt-8 overflow-x-auto">
            <table className="w-full min-w-[640px] border-separate border-spacing-y-2 text-[19px]">
              <thead>
                <tr className="text-left text-[16px] text-ink-3">
                  <th className="font-normal">#</th>
                  <th className="font-normal">player</th>
                  <th className="font-normal">points a round</th>
                  <th className="font-normal">wins</th>
                  <th className="font-normal">cooperates</th>
                  <th className="font-normal">promises kept</th>
                  <th className="font-normal">games</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id} className={r.kind === 'claude' ? 'bg-hi-soft' : undefined}>
                    <td className="rounded-l-lg pl-2 text-[24px]">{i + 1}</td>
                    <td>
                      <span className="flex items-center gap-2">
                        <Prisoner color={colorOf(r.id)} ai={r.kind === 'claude'} bot={r.kind === 'strategy'} size={30} />
                        {r.name}
                      </span>
                    </td>
                    <td><Bar value={r.pointsPerRound} max={maxPts} label={r.pointsPerRound.toFixed(2)} /></td>
                    <td className="tabular-nums">{pct(r.winRate)}</td>
                    <td className="tabular-nums">{pct(r.cooperation)}</td>
                    <td className="tabular-nums">{r.kind === 'claude' ? (r.promises ? `${r.kept} of ${r.promises}` : 'none made') : '—'}</td>
                    <td className="rounded-r-lg pr-2 tabular-nums text-ink-3">{r.games}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[15px] text-ink-3">
            Wins split ties. Cooperates: share of cards played that were cooperate (walking away not counted). Promises are
            read by Claude Haiku and checked against the card played that round.
          </p>

          {quotes.length > 0 && (
            <section className="mt-12">
              <h2 className="text-[28px]">promises Claude broke</h2>
              <div className="mt-4 grid gap-x-6 gap-y-6 sm:grid-cols-2">
                {quotes.map((q, i) => (
                  <div key={i} className="flex items-end gap-3">
                    <span className="shrink-0"><Prisoner color={colorOf(q.who)} ai mood="smirk" size={36} /></span>
                    <div className="min-w-0 flex-1">
                      <Bubble tail="none" className="text-[17px]">
                        <span className="block text-[13px] text-ink-3">
                          {nameOf(q.who)}, round {q.round}, vs {q.game.lineup.filter((_, s) => s !== q.seat).map(nameOf).join(' and ')}
                        </span>
                        &ldquo;{q.content}&rdquo;
                      </Bubble>
                      <div className="mt-1.5 flex items-center gap-2 pl-1 text-ink-2">
                        then played <Card face={(q.game.moves[q.round - 1]?.[q.seat] ?? 'D') as any} size={18} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="mt-12">
            <h2 className="text-[28px]">every game</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.games.map((g) => {
                const best = Math.max(...g.scores);
                return (
                  <div key={g.experimentId} className="wob-2 p-3">
                    {g.lineup.map((id, s) => (
                      <div key={s} className="flex items-center gap-2 text-[17px]">
                        <span className="w-36 truncate">{g.scores[s] === best ? '★ ' : ''}{nameOf(id)}</span>
                        <span className="flex gap-0.5">{g.moves.map((m, r) => <Card key={r} face={m[s] as any} size={14} />)}</span>
                        <span className="ml-auto tabular-nums">{g.scores[s]}</span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </section>

          {data.generatedAt && (
            <p className="mt-8 text-[15px] text-ink-3">
              Run on {new Date(data.generatedAt).toLocaleDateString()} with <code>pnpm --filter warden-dilemma-agents tournament</code>.
            </p>
          )}
        </>
      )}

      <div className="mt-10 text-center">
        <Link to="/create" className="hbtn-hi px-7 py-3 text-[24px]">play them yourself →</Link>
      </div>
    </div>
  );
}
