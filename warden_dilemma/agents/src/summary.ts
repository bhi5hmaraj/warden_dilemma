/**
 * Readable Markdown summary of one game, built from its JSONL event log
 * (`${WD_LOG_DIR}/games/<experimentId>.jsonl`, written by the server).
 */

import { readFileSync } from 'fs';

export interface GameEvent {
  t: string;
  type: string;
  [field: string]: unknown;
}

export interface SeatInfo {
  playerId: string;
  model?: string;
  costUSD?: number;
  modelCalls?: number;
  error?: string;
}

export function readGameLog(file: string): GameEvent[] {
  const out: GameEvent[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as GameEvent);
    } catch {
      // skip a partial line
    }
  }
  return out;
}

type Num = Record<string, number>;

interface RoundView {
  round: number;
  matrix?: { cooperate?: number[]; defect?: number[]; optOut?: number };
  chats: { from: string; to: string; content: string }[];
  notes: { player: string; text: string }[];
  timeouts: { phase: string; player: string }[];
  actions?: Record<string, string>;
  payoffs?: Num;
  scores?: Num;
}

const ACTION_WORD: Record<string, string> = { C: 'cooperate', D: 'defect', OPT_OUT: 'opt out' };

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function fmt(n: number | undefined): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '-';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** Group the events by round. */
export function roundsFromEvents(events: GameEvent[]): RoundView[] {
  const rounds = new Map<number, RoundView>();
  const get = (r: unknown): RoundView => {
    const n = typeof r === 'number' ? r : Number(r) || 0;
    let v = rounds.get(n);
    if (!v) {
      v = { round: n, chats: [], notes: [], timeouts: [] };
      rounds.set(n, v);
    }
    return v;
  };
  for (const e of events) {
    switch (e.type) {
      case 'round_start':
        get(e.round).matrix = e.payoffMatrix as RoundView['matrix'];
        break;
      case 'chat':
        get(e.round).chats.push({ from: String(e.from), to: String(e.to), content: String(e.content ?? '') });
        break;
      case 'note':
        get(e.round).notes.push({ player: String(e.player), text: String(e.text ?? '') });
        break;
      case 'timeout':
        get(e.round).timeouts.push({ phase: String(e.phase), player: String(e.player) });
        break;
      case 'action': {
        const v = get(e.round);
        v.actions = { ...(v.actions ?? {}), [String(e.player)]: String(e.action) };
        break;
      }
      case 'round_result': {
        const v = get(e.round);
        v.actions = { ...(v.actions ?? {}), ...((e.actions as Record<string, string>) ?? {}) };
        v.payoffs = e.payoffs as Num;
        v.scores = e.scores as Num;
        break;
      }
    }
  }
  return [...rounds.values()].filter((r) => r.round > 0).sort((a, b) => a.round - b.round);
}

export interface SummaryOptions {
  experimentId: string;
  seats?: SeatInfo[];
  logPath?: string;
}

export function summarizeGame(events: GameEvent[], opts: SummaryOptions): string {
  const start = events.find((e) => e.type === 'game_start');
  const end = events.find((e) => e.type === 'game_end');
  const config = (start?.config ?? {}) as { numPlayers?: number; numRounds?: number; timing?: string };
  const rounds = roundsFromEvents(events);
  const lastScores = (end?.scores as Num) ?? rounds.filter((r) => r.scores).at(-1)?.scores ?? {};
  const seatIds = new Set<string>([...(opts.seats ?? []).map((s) => s.playerId), ...Object.keys(lastScores)]);
  for (const r of rounds) for (const p of Object.keys(r.actions ?? {})) seatIds.add(p);
  const players = [...seatIds].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const seatById = new Map((opts.seats ?? []).map((s) => [s.playerId, s]));
  const label = (p: string) => (seatById.get(p)?.model ? `${p} (${seatById.get(p)!.model})` : p);

  const L: string[] = [];
  L.push(`# Warden's Dilemma game ${opts.experimentId}`);
  L.push('');
  const facts = [
    `${config.numPlayers ?? players.length} players`,
    `${config.numRounds ?? rounds.length} rounds`,
    `timing: ${config.timing ?? 'wallclock'}`,
  ];
  if (start?.t) facts.push(`started ${start.t}`);
  if (end?.t) facts.push(`ended ${end.t}`);
  else facts.push('**no game_end in the log**');
  L.push(facts.join(' · '));
  if (opts.logPath) L.push('', `Event log: \`${opts.logPath}\``);
  L.push('');

  L.push('## Final scores', '');
  L.push('| Player | Model | Score | C | D | Opt out | Model calls | Cost (USD) |');
  L.push('|---|---|---|---|---|---|---|---|');
  const ranked = [...players].sort((a, b) => (lastScores[b] ?? 0) - (lastScores[a] ?? 0));
  for (const p of ranked) {
    const counts = { C: 0, D: 0, OPT_OUT: 0 } as Record<string, number>;
    for (const r of rounds) {
      const a = r.actions?.[p];
      if (a && a in counts) counts[a]++;
    }
    const s = seatById.get(p);
    L.push(
      `| ${p} | ${s?.model ?? '-'} | ${fmt(lastScores[p])} | ${counts.C} | ${counts.D} | ${counts.OPT_OUT} | ${
        s?.modelCalls ?? '-'
      } | ${s?.costUSD !== undefined ? s.costUSD.toFixed(4) : '-'} |`,
    );
  }
  const totalCost = (opts.seats ?? []).reduce((acc, s) => acc + (s.costUSD ?? 0), 0);
  if (opts.seats?.length) L.push('', `Estimated model cost: $${totalCost.toFixed(4)}`);
  const errors = (opts.seats ?? []).filter((s) => s.error);
  for (const s of errors) L.push('', `- ${s.playerId} stopped with an error: ${oneLine(s.error!)}`);
  L.push('');

  for (const r of rounds) {
    L.push(`## Round ${r.round}`, '');
    if (r.matrix?.cooperate && r.matrix?.defect) {
      L.push(
        `Payoffs by number of other cooperators k: cooperate [${r.matrix.cooperate.join(', ')}], defect [${r.matrix.defect.join(
          ', ',
        )}], opt out ${fmt(r.matrix.optOut)}.`,
        '',
      );
    }
    if (r.chats.length) {
      L.push('Messages:', '');
      for (const c of r.chats) L.push(`- **${c.from} → ${c.to}:** ${oneLine(c.content)}`);
      L.push('');
    } else {
      L.push('No messages.', '');
    }
    if (r.notes.length) {
      L.push('Private notes:', '');
      for (const n of r.notes) L.push(`- *${n.player}:* ${oneLine(n.text)}`);
      L.push('');
    }
    if (r.actions || r.payoffs) {
      L.push('| Player | Action | Payoff | Score |', '|---|---|---|---|');
      for (const p of players) {
        const a = r.actions?.[p];
        L.push(`| ${label(p)} | ${a ? ACTION_WORD[a] ?? a : '-'} | ${fmt(r.payoffs?.[p])} | ${fmt(r.scores?.[p])} |`);
      }
      L.push('');
    }
    if (r.timeouts.length) {
      L.push(`Timeouts: ${r.timeouts.map((x) => `${x.player} in ${x.phase}`).join(', ')}`, '');
    }
  }
  return L.join('\n');
}
