import { describe, it, expect, vi, beforeEach } from 'vitest';

const config = {
  numPlayers: 3,
  numRounds: 2,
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

vi.mock('../src/services/redis.service', () => ({
  getExperiment: vi.fn(async (experimentId: string) => ({
    id: experimentId,
    name: 'Agent API Test',
    status: 'SETUP',
    config,
  })),
  saveExperiment: vi.fn(async () => {}),
}));

import { issueAgentTokens, resetAgentRegistry, unregisterGameRoom } from '../src/agents/agent-registry';
import {
  getState,
  sendMessage,
  endTurn,
  submitAction,
  waitForChange,
  writeNote,
  readNotes,
  resetAgentNotes,
  AgentApiError,
} from '../src/agents/agent-api';
import { GameRoom } from '../src/rooms/GameRoom';

describe('agent API', () => {
  let tokens: Record<string, string>;

  beforeEach(() => {
    resetAgentRegistry();
    resetAgentNotes();
    tokens = issueAgentTokens('exp-api', config as any);
  });

  it('rejects unknown tokens', async () => {
    await expect(getState('nope')).rejects.toBeInstanceOf(AgentApiError);
    await expect(waitForChange('nope', 10)).rejects.toBeInstanceOf(AgentApiError);
  });

  it('returns a waiting state before the room exists', async () => {
    const s = await getState(tokens.player_0);
    expect(s.phase).toBe('waiting');
    expect(s.you).toBe('player_0');
    expect(s.otherPlayers).toEqual(['player_1', 'player_2']);
    expect(s.totalRounds).toBe(2);
    expect(s.gameOver).toBe(false);
    expect(await sendMessage(tokens.player_0, 'player_1', 'hi')).toMatchObject({ ok: false });
  });

  it('plays chat, end turn and actions through the room', async () => {
    const room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-api' } as any);

    room.state.currentRound = 1;
    room.state.phase = 'communication';
    room.state.phaseEndsAt = Date.now() + 30_000;

    const sent = await sendMessage(tokens.player_0, 'player_1', 'let us cooperate');
    expect(sent.ok).toBe(true);
    expect(await sendMessage(tokens.player_0, 'player_0', 'me')).toMatchObject({ ok: false });

    const s1 = await getState(tokens.player_1);
    expect(s1.messages).toEqual([
      expect.objectContaining({ round: 1, from: 'player_0', to: 'player_1', text: 'let us cooperate' }),
    ]);
    expect(s1.secondsLeft).toBeGreaterThan(25);
    expect(s1.next).toMatch(/end_turn/);

    expect((await endTurn(tokens.player_0)).ok).toBe(true);
    expect(await submitAction(tokens.player_0, 'C')).toMatchObject({ ok: false, error: 'Not in action phase' });

    room.state.phase = 'action';
    expect(await endTurn(tokens.player_0)).toMatchObject({ ok: false });
    const acted = await submitAction(tokens.player_0, 'D');
    expect(acted.ok).toBe(true);
    if (acted.ok) {
      expect(acted.state.actionSubmitted).toBe(true);
      expect(acted.state.yourAction).toBe('D');
    }
    expect(await submitAction(tokens.player_0, 'C')).toMatchObject({ ok: false });
  });

  it('waitForChange wakes on phase change and on an incoming message, and times out', async () => {
    const room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-api' } as any);
    room.state.currentRound = 1;
    room.state.phase = 'announcement';

    setTimeout(() => {
      room.state.phase = 'communication';
    }, 50);
    const t0 = Date.now();
    const w1 = await waitForChange(tokens.player_1, 5_000);
    expect(w1.changed).toBe(true);
    expect(w1.state.phase).toBe('communication');
    expect(Date.now() - t0).toBeLessThan(2_000);

    setTimeout(() => {
      room.sendChatFrom('player_0', 'player_1', 'ping');
    }, 50);
    const w2 = await waitForChange(tokens.player_1, 5_000);
    expect(w2.changed).toBe(true);
    expect(w2.state.messages.at(-1)?.text).toBe('ping');

    // A message to someone else is not a change for player_1.
    setTimeout(() => {
      room.sendChatFrom('player_1', 'player_0', 'pong');
    }, 20);
    const w3 = await waitForChange(tokens.player_1, 400);
    expect(w3.changed).toBe(false);
  });

  it('keeps the final state readable after the room is disposed', async () => {
    const room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-api' } as any);
    room.state.currentRound = 2;
    room.state.phase = 'ended';
    unregisterGameRoom('exp-api', room);

    const s = await getState(tokens.player_0);
    expect(s.phase).toBe('ended');
    expect(s.gameOver).toBe(true);
    const w = await waitForChange(tokens.player_0, 5_000);
    expect(w.state.gameOver).toBe(true);
  });

  it('stores private notes per seat', async () => {
    expect((await writeNote(tokens.player_0, 'player_1 promised C')).ok).toBe(true);
    expect(await writeNote(tokens.player_0, '  ')).toMatchObject({ ok: false });
    expect((await readNotes(tokens.player_0)).map((n) => n.text)).toEqual(['player_1 promised C']);
    expect(await readNotes(tokens.player_1)).toEqual([]);
  });
});
