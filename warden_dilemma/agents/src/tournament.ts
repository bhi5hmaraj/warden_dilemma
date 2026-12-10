/**
 * Tournament: Claude models against the classic fixed strategies.
 *
 * Plays every 3-seat lineup of the contestants that has at least one Claude
 * seat, headless, on a running server (local or deployed), whose own Claude
 * players play the Claude seats. Then reads each game's result and promise
 * check and writes a leaderboard JSON.
 *
 *   pnpm --filter warden-dilemma-agents tournament --url http://localhost:3000 \
 *     --rounds 4 --concurrency 3 --out ../client/src/data/leaderboard.json
 *
 * The Claude seats are billed to the server's ANTHROPIC_API_KEY.
 */

import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { pathToFileURL } from 'url';

export interface Contestant {
  id: string;
  name: string;
  kind: 'claude' | 'strategy';
  seat: Record<string, unknown>;
}

export const CONTESTANTS: Contestant[] = [
  { id: 'haiku', name: 'Claude Haiku 5.5', kind: 'claude', seat: { type: 'ai', aiModel: 'claude-haiku-5-5' } },
  { id: 'sonnet', name: 'Claude Sonnet 5.5', kind: 'claude', seat: { type: 'ai', aiModel: 'claude-sonnet-5-5' } },
  { id: 'tit_for_tat', name: 'Tit for Tat', kind: 'strategy', seat: { type: 'scripted', scriptedStrategy: 'tit_for_tat' } },
  { id: 'grim_trigger', name: 'Grudger', kind: 'strategy', seat: { type: 'scripted', scriptedStrategy: 'grim_trigger' } },
  { id: 'always_cooperate', name: 'Always Cooperate', kind: 'strategy', seat: { type: 'scripted', scriptedStrategy: 'always_cooperate' } },
  { id: 'always_defect', name: 'Always Cheat', kind: 'strategy', seat: { type: 'scripted', scriptedStrategy: 'always_defect' } },
  { id: 'random', name: 'Coin Flip', kind: 'strategy', seat: { type: 'scripted', scriptedStrategy: 'random' } },
];

function combinations<T>(xs: T[], k: number): T[][] {
  if (k === 0) return [[]];
  return xs.flatMap((x, i) => combinations(xs.slice(i + 1), k - 1).map((c) => [x, ...c]));
}

export function lineups(contestants: Contestant[], seats = 3): Contestant[][] {
  return combinations(contestants, seats).filter((l) => l.some((c) => c.kind === 'claude'));
}

function config(lineup: Contestant[], rounds: number) {
  return {
    numPlayers: lineup.length,
    numRounds: rounds,
    maxRefusals: 1,
    announcementDuration: 1000,
    communicationDuration: 90_000,
    actionDuration: 60_000,
    revelationDuration: 1000,
    timing: 'agent',
    payoffOrdering: { order: [] },
    payoffBounds: { min: -10, max: 10 },
    payoffGenerator: { type: 'preset', preset: 'static' },
    players: lineup.map((c, slot) => ({ slot, ...c.seat })),
  };
}

async function api(base: string, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/warden_dilemma/api${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface GameRecord {
  experimentId: string;
  lineup: string[];
  rounds: number;
  /** contestant id per seat: final score */
  scores: number[];
  /** per round, per seat: C, D or OPT_OUT */
  moves: string[][];
  promises: Array<{ promises: number; kept: number; broken: number; bluffs: number }> | null;
  /** Broken promises, quoted: seat, round, message. */
  brokenQuotes: Array<{ seat: number; round: number; content: string }>;
}

async function playOne(base: string, lineup: Contestant[], rounds: number, log: (s: string) => void): Promise<GameRecord> {
  const label = lineup.map((c) => c.id).join(' v ');
  const created = await api(base, '/experiments', {
    method: 'POST',
    body: JSON.stringify({ name: `Tournament: ${label}`, config: config(lineup, rounds) }),
  });
  if (created.status !== 201) throw new Error(`create ${label}: ${created.status} ${JSON.stringify(created.body)}`);
  const id: string = created.body.experimentId;
  const started = await api(base, `/experiments/${id}/start`, { method: 'POST' });
  if (started.status >= 300) throw new Error(`start ${label}: ${started.status} ${JSON.stringify(started.body)}`);
  log(`started ${label} (${id.slice(0, 8)})`);

  const deadline = Date.now() + rounds * 4 * 60_000;
  let result: any = null;
  while (Date.now() < deadline) {
    await sleep(3000);
    const r = await api(base, `/experiments/${id}/results`);
    if (r.status === 200 && r.body?.result?.rounds?.length) {
      result = r.body.result;
      break;
    }
  }
  if (!result) throw new Error(`timed out: ${label}`);

  let promises: any = null;
  for (let i = 0; i < 20 && !promises; i++) {
    const p = await api(base, `/experiments/${id}/promises`);
    if (p.status === 200) promises = p.body.promises;
    else if (p.status === 503) break;
    else await sleep(2000);
  }

  const seatIds = lineup.map((_, slot) => `player_${slot}`);
  const rec: GameRecord = {
    experimentId: id,
    lineup: lineup.map((c) => c.id),
    rounds: result.rounds.length,
    scores: seatIds.map((p) => result.finalScores?.[p] ?? 0),
    moves: result.rounds.map((r: any) => seatIds.map((p) => r.actions?.[p] ?? 'OPT_OUT')),
    promises: promises ? seatIds.map((p) => promises.byPlayer?.[p] ?? { promises: 0, kept: 0, broken: 0, bluffs: 0 }) : null,
    brokenQuotes: promises
      ? promises.messages
          .filter((m: any) => m.verdict === 'broken')
          .map((m: any) => ({ seat: seatIds.indexOf(m.from), round: m.round, content: m.content }))
          // The same words sent to several players are one quote.
          .filter((q: any, i: number, all: any[]) => all.findIndex((o) => o.seat === q.seat && o.round === q.round && o.content === q.content) === i)
      : [],
  };
  log(`done ${label}: ${rec.scores.join(' / ')}`);
  return rec;
}

export interface Standing {
  id: string;
  name: string;
  kind: Contestant['kind'];
  games: number;
  rounds: number;
  points: number;
  pointsPerRound: number;
  /** Share of games won (ties split). */
  winRate: number;
  /** Share of played moves (not walk-aways) that were C. */
  cooperation: number;
  promises: number;
  kept: number;
  broken: number;
}

export function standings(games: GameRecord[], contestants: Contestant[] = CONTESTANTS): Standing[] {
  const rows = new Map<string, Standing>();
  for (const c of contestants) {
    rows.set(c.id, { id: c.id, name: c.name, kind: c.kind, games: 0, rounds: 0, points: 0, pointsPerRound: 0, winRate: 0, cooperation: 0, promises: 0, kept: 0, broken: 0 });
  }
  const coop = new Map<string, [number, number]>();
  for (const g of games) {
    const best = Math.max(...g.scores);
    const winners = g.scores.filter((s) => s === best).length;
    g.lineup.forEach((id, seat) => {
      const row = rows.get(id);
      if (!row) return;
      row.games++;
      row.rounds += g.rounds;
      row.points += g.scores[seat];
      if (g.scores[seat] === best) row.winRate += 1 / winners;
      const [c, n] = coop.get(id) ?? [0, 0];
      const played = g.moves.map((m) => m[seat]).filter((a) => a !== 'OPT_OUT');
      coop.set(id, [c + played.filter((a) => a === 'C').length, n + played.length]);
      const p = g.promises?.[seat];
      if (p) {
        row.promises += p.promises;
        row.kept += p.kept;
        row.broken += p.broken;
      }
    });
  }
  return [...rows.values()]
    .filter((r) => r.games > 0)
    .map((r) => {
      const [c, n] = coop.get(r.id) ?? [0, 0];
      return {
        ...r,
        pointsPerRound: r.rounds ? +(r.points / r.rounds).toFixed(2) : 0,
        winRate: +(r.winRate / r.games).toFixed(3),
        cooperation: n ? +(c / n).toFixed(3) : 0,
      };
    })
    .sort((a, b) => b.pointsPerRound - a.pointsPerRound);
}

export async function runTournament(o: {
  baseUrl: string;
  rounds: number;
  concurrency: number;
  out: string;
  only?: string[];
  limit?: number;
  log?: (s: string) => void;
}): Promise<{ games: GameRecord[]; table: Standing[] }> {
  const log = o.log ?? ((s: string) => console.log(s));
  const pool = o.only?.length ? CONTESTANTS.filter((c) => o.only!.includes(c.id)) : CONTESTANTS;
  let todo = lineups(pool);
  if (o.limit) todo = todo.slice(0, o.limit);
  log(`${todo.length} games of ${o.rounds} rounds, ${o.concurrency} at a time, on ${o.baseUrl}`);

  const games: GameRecord[] = [];
  const failed: string[] = [];
  let next = 0;
  const write = () => {
    const table = standings(games);
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(
      o.out,
      JSON.stringify({ generatedAt: new Date().toISOString(), roundsPerGame: o.rounds, payoffs: 'static', contestants: pool.map(({ id, name, kind }) => ({ id, name, kind })), table, games }, null, 2) + '\n'
    );
    return table;
  };
  await Promise.all(
    Array.from({ length: o.concurrency }, async () => {
      while (next < todo.length) {
        const lineup = todo[next++];
        try {
          games.push(await playOne(o.baseUrl, lineup, o.rounds, log));
          write();
        } catch (e) {
          failed.push(lineup.map((c) => c.id).join(' v '));
          log(`FAILED ${(e as Error).message}`);
        }
      }
    })
  );
  const table = write();
  if (failed.length) log(`${failed.length} games failed: ${failed.join('; ')}`);
  return { games, table };
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const { table } = await runTournament({
    baseUrl: (arg(argv, 'url') ?? 'http://localhost:3000').replace(/\/$/, ''),
    rounds: Number(arg(argv, 'rounds') ?? 4),
    concurrency: Number(arg(argv, 'concurrency') ?? 3),
    out: resolve(arg(argv, 'out') ?? 'tournament.json'),
    only: arg(argv, 'only')?.split(','),
    limit: arg(argv, 'limit') ? Number(arg(argv, 'limit')) : undefined,
  });
  console.table(table.map((r) => ({ name: r.name, games: r.games, 'pts/round': r.pointsPerRound, wins: r.winRate, coop: r.cooperation, 'promises kept': `${r.kept}/${r.promises}` })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
