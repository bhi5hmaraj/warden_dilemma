/**
 * Classic fixed strategies for `scripted` seats.
 *
 * The textbook strategies are for two players; here "the others" are read as
 * one opponent: they cooperated last round when at least half of those who
 * played (did not walk away) cooperated.
 */

import type { ScriptedStrategy } from '../types';

export type Move = 'C' | 'D' | 'OPT_OUT';

/** One past round: every seat's action. */
export type PastRound = Record<string, Move>;

export const STRATEGY_INFO: Record<ScriptedStrategy, { name: string; rule: string }> = {
  tit_for_tat: {
    name: 'Tit for Tat',
    rule: 'I cooperate first, then do whatever most of you did last round.',
  },
  grim_trigger: {
    name: 'Grudger',
    rule: 'I cooperate until anyone cheats. After that I cheat forever.',
  },
  always_cooperate: {
    name: 'Always Cooperate',
    rule: 'I cooperate every round, whatever you do.',
  },
  always_defect: {
    name: 'Always Cheat',
    rule: 'I cheat every round, whatever you do.',
  },
  random: {
    name: 'Coin Flip',
    rule: 'I flip a coin every round.',
  },
};

export function isScriptedStrategy(s: unknown): s is ScriptedStrategy {
  return typeof s === 'string' && s in STRATEGY_INFO;
}

/** Did most of the others (who played) cooperate in this round? */
function othersMostlyCooperated(round: PastRound, me: string): boolean {
  const played = Object.entries(round).filter(([id, a]) => id !== me && a !== 'OPT_OUT');
  if (played.length === 0) return true;
  const coop = played.filter(([, a]) => a === 'C').length;
  return coop * 2 >= played.length;
}

function anyOtherCheated(history: PastRound[], me: string): boolean {
  return history.some((r) => Object.entries(r).some(([id, a]) => id !== me && a === 'D'));
}

export function scriptedMove(
  strategy: ScriptedStrategy,
  history: PastRound[],
  me: string,
  rand: () => number = Math.random
): 'C' | 'D' {
  switch (strategy) {
    case 'always_cooperate':
      return 'C';
    case 'always_defect':
      return 'D';
    case 'random':
      return rand() < 0.5 ? 'C' : 'D';
    case 'grim_trigger':
      return anyOtherCheated(history, me) ? 'D' : 'C';
    case 'tit_for_tat': {
      const last = history[history.length - 1];
      return !last || othersMostlyCooperated(last, me) ? 'C' : 'D';
    }
  }
}
