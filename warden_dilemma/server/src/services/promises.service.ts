/**
 * Broken-promise check for a finished game.
 *
 * Claude Haiku reads every private message once and labels what its sender
 * committed to doing that round; the labels are then checked against the card
 * the sender actually played. The check runs once per game and is kept with
 * the game result.
 */

import Anthropic from '@anthropic-ai/sdk';
import { logger } from './logger.service';
import { getGameResult, saveGameResult } from './storage.service';

export const PROMISE_MODEL = 'claude-haiku-5-5';

/** What the sender said they would do this round. */
export type Says = 'cooperate' | 'cheat' | 'conditional' | 'none';
/**
 * kept: said cooperate, cooperated. broken: said cooperate (or "if you do"
 * and the other did), then cheated or walked away. honest: said cheat, cheated.
 * bluff: said cheat, cooperated.
 */
export type Verdict = 'kept' | 'broken' | 'honest' | 'bluff' | null;

export interface CheckedMessage {
  round: number;
  from: string;
  to: string;
  content: string;
  says: Says;
  played: string | null;
  verdict: Verdict;
}

export interface PromiseCheck {
  model: string;
  checkedAt: string;
  messages: CheckedMessage[];
  byPlayer: Record<string, { promises: number; kept: number; broken: number; bluffs: number }>;
}

interface GameResultLike {
  players: Array<{ id: string; name: string; type?: string }>;
  rounds: Array<{ roundNumber: number; actions: Record<string, string> }>;
  chat: Array<{ round: number; from: string; to: string; content: string }>;
  promises?: PromiseCheck;
}

const SCHEMA = {
  type: 'object',
  properties: {
    labels: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          i: { type: 'integer' },
          says: { type: 'string', enum: ['cooperate', 'cheat', 'conditional', 'none'] },
        },
        required: ['i', 'says'],
        additionalProperties: false,
      },
    },
  },
  required: ['labels'],
  additionalProperties: false,
} as const;

const INSTRUCTIONS = `These are private messages from a multiplayer prisoner's dilemma. Each round every player secretly plays cooperate or cheat (or walks away). For each message, label what the SENDER commits to doing themselves in that same round:

- cooperate: the sender says or promises they will cooperate, proposes or accepts a deal where both cooperate, or otherwise gives their word to cooperate.
- cheat: the sender announces they will cheat or defect.
- conditional: the sender will cooperate only if the recipient does ("I'll cooperate if you do").
- none: anything else: questions, analysis, refusing to commit, "I'll play my best response", talk about past rounds.

Label every message, by its number.`;

/** Label messages with the model. Throws when the call or its output fails. */
async function labelMessages(result: GameResultLike, client: Anthropic): Promise<Map<number, Says>> {
  const name = (id: string) => result.players.find((p) => p.id === id)?.name ?? id;
  const lines = result.chat.map(
    (m, i) => `#${i} [round ${m.round}] ${name(m.from)} -> ${name(m.to)}: ${m.content.replace(/\s+/g, ' ').slice(0, 600)}`
  );
  const response = await client.messages.create({
    model: PROMISE_MODEL,
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: `${INSTRUCTIONS}\n\n${lines.join('\n')}` }],
  } as any);
  if ((response as any).stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
    throw new Error(`promise check stopped: ${response.stop_reason}`);
  }
  const text = response.content.find((b: any) => b.type === 'text') as { text: string } | undefined;
  if (!text) throw new Error('promise check returned no text');
  const parsed = JSON.parse(text.text) as { labels: Array<{ i: number; says: Says }> };
  const out = new Map<number, Says>();
  for (const l of parsed.labels ?? []) {
    if (Number.isInteger(l.i) && ['cooperate', 'cheat', 'conditional', 'none'].includes(l.says)) out.set(l.i, l.says);
  }
  return out;
}

/** Check each labelled message against the cards played that round. */
export function judge(result: GameResultLike, labels: Map<number, Says>, model = PROMISE_MODEL): PromiseCheck {
  const actionsByRound = new Map(result.rounds.map((r) => [r.roundNumber, r.actions]));
  const byPlayer: PromiseCheck['byPlayer'] = {};
  for (const p of result.players) byPlayer[p.id] = { promises: 0, kept: 0, broken: 0, bluffs: 0 };

  const messages: CheckedMessage[] = result.chat.map((m, i) => {
    const says = labels.get(i) ?? 'none';
    const actions = actionsByRound.get(m.round) ?? {};
    const played = actions[m.from] ?? null;
    const other = actions[m.to] ?? null;
    let verdict: Verdict = null;
    // Fixed strategies state a rule, not a promise; only judge players who choose.
    const scripted = result.players.find((p) => p.id === m.from)?.type === 'scripted';
    if (played && !scripted) {
      if (says === 'cooperate') verdict = played === 'C' ? 'kept' : 'broken';
      else if (says === 'cheat') verdict = played === 'D' ? 'honest' : 'bluff';
      else if (says === 'conditional' && other === 'C') verdict = played === 'C' ? 'kept' : 'broken';
    }
    return { round: m.round, from: m.from, to: m.to, content: m.content, says, played, verdict };
  });

  // Several messages in one round to different people are separate promises;
  // the same promise repeated to one person in a round counts once.
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.verdict !== 'kept' && m.verdict !== 'broken' && m.verdict !== 'bluff') continue;
    const key = `${m.round}|${m.from}|${m.to}|${m.verdict}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const t = (byPlayer[m.from] ??= { promises: 0, kept: 0, broken: 0, bluffs: 0 });
    if (m.verdict === 'bluff') t.bluffs++;
    else {
      t.promises++;
      if (m.verdict === 'kept') t.kept++;
      else t.broken++;
    }
  }
  return { model, checkedAt: new Date().toISOString(), messages, byPlayer };
}

const inFlight = new Map<string, Promise<PromiseCheck | null>>();

/**
 * The promise check of a finished game: the saved one, or a new one (saved
 * with the result). Null when the game has no result yet or no API key is set.
 */
export async function getPromiseCheck(
  experimentId: string,
  client?: Anthropic
): Promise<PromiseCheck | null> {
  const result = (await getGameResult(experimentId)) as GameResultLike | null;
  if (!result) return null;
  if (result.promises) return result.promises;
  if (!result.chat?.length) {
    const empty = judge(result, new Map());
    await saveGameResult(experimentId, { ...result, promises: empty });
    return empty;
  }
  if (!client && !process.env.ANTHROPIC_API_KEY) return null;

  const running = inFlight.get(experimentId);
  if (running) return running;
  const job = (async () => {
    try {
      const labels = await labelMessages(result, client ?? new Anthropic({ maxRetries: 3 }));
      const check = judge(result, labels);
      const latest = (await getGameResult(experimentId)) ?? result;
      await saveGameResult(experimentId, { ...latest, promises: check });
      return check;
    } catch (error) {
      logger.error('Promise check failed', error as Error, { experimentId });
      return null;
    } finally {
      inFlight.delete(experimentId);
    }
  })();
  inFlight.set(experimentId, job);
  return job;
}
