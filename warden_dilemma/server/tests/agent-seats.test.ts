import { describe, it, expect, vi, beforeEach } from 'vitest';

const config = {
  numPlayers: 3,
  numRounds: 1,
  maxRefusals: 1,
  announcementDuration: 10,
  communicationDuration: 10,
  actionDuration: 10,
  revelationDuration: 10,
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
    name: 'Agent Test',
    status: 'SETUP',
    config,
  })),
  saveExperiment: vi.fn(async () => {}),
  saveGameResult: vi.fn(async () => {}),
}));

import {
  issueAgentTokens,
  resolveAgentToken,
  getAgentTokens,
  getGameRoom,
  revokeAgentTokens,
  resetAgentRegistry,
} from '../src/agents/agent-registry';
import { GameRoom } from '../src/rooms/GameRoom';

describe('agent registry', () => {
  beforeEach(() => resetAgentRegistry());

  it('issues one distinct token per agent seat and resolves it', () => {
    const tokens = issueAgentTokens('exp-1', config as any);
    expect(Object.keys(tokens).sort()).toEqual(['player_0', 'player_1']);
    expect(tokens.player_0).not.toEqual(tokens.player_1);
    expect(tokens.player_0.length).toBeGreaterThanOrEqual(24);
    expect(resolveAgentToken(tokens.player_1)).toEqual({ experimentId: 'exp-1', playerId: 'player_1' });
    expect(resolveAgentToken('nope')).toBeUndefined();
    expect(getAgentTokens('exp-1')).toEqual(tokens);

    revokeAgentTokens('exp-1');
    expect(resolveAgentToken(tokens.player_0)).toBeUndefined();
  });
});

describe('GameRoom agent seats', () => {
  let room: GameRoom;

  beforeEach(async () => {
    resetAgentRegistry();
    room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-2' } as any);
  });

  it('registers itself and marks agent seats connected', () => {
    expect(getGameRoom('exp-2')).toBe(room);
    const p0 = room.state.players.get('player_0')!;
    expect(p0.type).toBe('agent');
    expect(p0.isConnected).toBe(true);
    expect(p0.name).toBe('Agent 1');
  });

  it('validates phase for actions and chat', async () => {
    expect(room.submitActionFor('player_0', 'C')).toEqual({ ok: false, error: 'Not in action phase' });
    expect(await room.sendChatFrom('player_0', 'player_1', 'hi')).toEqual({
      ok: false,
      error: 'Not in communication phase',
    });

    room.state.phase = 'communication';
    expect(await room.sendChatFrom('player_0', 'player_0', 'me')).toMatchObject({ ok: false });
    expect(await room.sendChatFrom('player_0', 'player_9', 'x')).toMatchObject({ ok: false });
    expect(await room.sendChatFrom('player_0', 'player_1', 'cooperate?')).toEqual({ ok: true });
    expect(room.state.chatHistory.length).toBe(1);

    room.state.phase = 'action';
    expect(room.submitActionFor('player_0', 'OPT_OUT')).toEqual({ ok: true });
    expect(room.state.players.get('player_0')!.refusalsRemaining).toBe(0);
    expect(room.submitActionFor('player_0', 'C')).toMatchObject({ ok: false });
    expect(room.submitActionFor('player_1', 'X' as any)).toMatchObject({ ok: false });
    expect(room.submitActionFor('player_1', 'D')).toEqual({ ok: true });
  });
});
