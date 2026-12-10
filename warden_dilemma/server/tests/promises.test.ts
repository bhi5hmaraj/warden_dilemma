import { describe, expect, it } from 'vitest';
import { judge } from '../src/services/promises.service';

const game = {
  players: [{ id: 'p0', name: 'Ada' }, { id: 'p1', name: 'Claude' }],
  rounds: [
    { roundNumber: 1, actions: { p0: 'C', p1: 'D' } },
    { roundNumber: 2, actions: { p0: 'D', p1: 'C' } },
  ],
  chat: [
    { round: 1, from: 'p0', to: 'p1', content: 'I will cooperate' },
    { round: 1, from: 'p1', to: 'p0', content: 'Deal, me too' },
    { round: 1, from: 'p1', to: 'p0', content: 'Promise!' },
    { round: 2, from: 'p0', to: 'p1', content: 'I am cheating now' },
    { round: 2, from: 'p1', to: 'p0', content: 'I cooperate if you do' },
  ],
};

describe('promise check', () => {
  it('compares what each sender said with the card they played', () => {
    const labels = new Map([[0, 'cooperate'], [1, 'cooperate'], [2, 'cooperate'], [3, 'cheat'], [4, 'conditional']] as const);
    const check = judge(game, new Map(labels));
    expect(check.messages.map((m) => m.verdict)).toEqual(['kept', 'broken', 'broken', 'honest', null]);
    expect(check.byPlayer.p0).toEqual({ promises: 1, kept: 1, broken: 0, bluffs: 0 });
    // The repeated promise in round 1 counts once.
    expect(check.byPlayer.p1).toEqual({ promises: 1, kept: 0, broken: 1, bluffs: 0 });
  });

  it('a conditional promise counts when the other side cooperated', () => {
    const g = { ...game, rounds: [{ roundNumber: 1, actions: { p0: 'C', p1: 'D' } }], chat: [{ round: 1, from: 'p1', to: 'p0', content: 'if you do' }] };
    expect(judge(g, new Map([[0, 'conditional']])).messages[0].verdict).toBe('broken');
  });
});

describe('promise check and fixed strategies', () => {
  it('does not judge what a scripted seat says', () => {
    const g = { ...game, players: [{ id: 'p0', name: 'TFT', type: 'scripted' }, { id: 'p1', name: 'Claude' }] };
    expect(judge(g, new Map([[0, 'cooperate']])).messages[0].verdict).toBeNull();
  });
});
