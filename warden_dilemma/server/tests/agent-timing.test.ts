import { describe, it, expect, vi, beforeAll } from 'vitest';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const config = {
  numPlayers: 3,
  numRounds: 2,
  maxRefusals: 1,
  announcementDuration: 50,
  communicationDuration: 60000, // must end early through end_turn
  actionDuration: 60000, // must end early once agents submit
  revelationDuration: 50,
  timing: 'agent',
  payoffOrdering: { order: [] },
  payoffBounds: { min: -10, max: 10 },
  payoffGenerator: { type: 'preset', preset: 'static' },
  players: [
    { slot: 0, type: 'agent' },
    { slot: 1, type: 'agent' },
    { slot: 2, type: 'scripted', scriptedStrategy: 'always_cooperate' },
  ],
};

vi.mock('../src/services/storage.service', () => ({
  getExperiment: vi.fn(async (experimentId: string) => ({
    id: experimentId,
    name: 'Agent Timing Test',
    status: 'SETUP',
    config,
  })),
  saveExperiment: vi.fn(async () => {}),
  saveGameResult: vi.fn(async () => {}),
}));

import { GameRoom } from '../src/rooms/GameRoom';
import { gameLogPath } from '../src/agents/game-log';

describe('agent timing + event log', () => {
  beforeAll(() => {
    process.env.WD_LOG_DIR = mkdtempSync(path.join(tmpdir(), 'wd-log-'));
  });

  it('ends phases once agents are done and writes the JSONL log', async () => {
    const room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-timing' } as any);

    // Scripted agents: chat + end_turn in communication, C/D in action.
    room.gameEvents.on('event', (ev: any) => {
      if (ev.type !== 'phase') return;
      setTimeout(async () => {
        if (ev.phase === 'communication') {
          await room.sendChatFrom('player_0', 'player_1', 'Let us both cooperate.');
          room.endTurnFor('player_0');
          room.endTurnFor('player_0'); // idempotent
          room.endTurnFor('player_1');
        } else if (ev.phase === 'action') {
          room.submitActionFor('player_0', 'C');
          room.submitActionFor('player_1', 'D');
        }
      }, 5);
    });

    const ended = new Promise<void>((resolve) =>
      room.gameEvents.on('event', (ev: any) => ev.type === 'game_end' && resolve())
    );
    const startedAt = Date.now();
    await room.startGame();
    await ended;
    expect(Date.now() - startedAt).toBeLessThan(5000);
    await room.onDispose();

    const events = readFileSync(gameLogPath('exp-timing'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    for (const ev of events) {
      expect(typeof ev.t).toBe('string');
      expect(typeof ev.type).toBe('string');
    }
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('game_start');
    expect(events[0].config.timing).toBe('agent');
    expect(types.filter((t) => t === 'round_start').length).toBe(2);
    expect(types.filter((t) => t === 'chat').length).toBe(2);
    expect(types.filter((t) => t === 'end_turn').length).toBe(4);
    expect(types.filter((t) => t === 'action').length).toBe(6); // 2 agents + the scripted seat, 2 rounds
    expect(types.filter((t) => t === 'round_result').length).toBe(2);
    expect(types).not.toContain('timeout');
    expect(types[types.length - 2]).toBe('game_end');

    const chat = events.find((e) => e.type === 'chat');
    expect(chat).toMatchObject({ round: 1, from: 'player_0', to: 'player_1', content: 'Let us both cooperate.' });
    const result = events.find((e) => e.type === 'round_result');
    expect(result.actions).toMatchObject({ player_0: 'C', player_1: 'D', player_2: 'C' });
    expect(events.find((e) => e.type === 'round_start').payoffMatrix.cooperate).toBeDefined();
    const end = events.find((e) => e.type === 'game_end');
    expect(Object.keys(end.scores).sort()).toEqual(['player_0', 'player_1', 'player_2']);
  });
});
