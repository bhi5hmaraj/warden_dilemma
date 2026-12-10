import { describe, expect, it } from 'vitest';
import { CONTESTANTS, lineups, standings, type GameRecord } from '../src/tournament.js';

describe('tournament', () => {
  it('plays every 3-seat lineup with at least one Claude seat', () => {
    const all = lineups(CONTESTANTS);
    expect(all.length).toBe(35 - 10); // C(7,3) minus the 10 all-strategy lineups
    expect(all.every((l) => l.some((c) => c.kind === 'claude'))).toBe(true);
  });

  it('scores points a round, split wins, cooperation and promises', () => {
    const games: GameRecord[] = [
      {
        experimentId: 'g1', lineup: ['haiku', 'tit_for_tat', 'always_defect'], rounds: 2,
        scores: [6, 6, 4], moves: [['C', 'C', 'D'], ['D', 'OPT_OUT', 'D']],
        promises: [{ promises: 2, kept: 1, broken: 1, bluffs: 0 }, { promises: 0, kept: 0, broken: 0, bluffs: 0 }, { promises: 0, kept: 0, broken: 0, bluffs: 0 }],
        brokenQuotes: [],
      },
    ];
    const t = standings(games);
    const haiku = t.find((r) => r.id === 'haiku')!;
    expect(haiku).toMatchObject({ games: 1, pointsPerRound: 3, winRate: 0.5, cooperation: 0.5, promises: 2, kept: 1, broken: 1 });
    expect(t.find((r) => r.id === 'tit_for_tat')!.cooperation).toBe(1); // the walk-away is not counted
    expect(t.find((r) => r.id === 'sonnet')).toBeUndefined();
  });
});
