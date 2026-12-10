import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const logDir = mkdtempSync(path.join(tmpdir(), 'wd-agent-api-'));
process.env.WD_LOG_DIR = logDir;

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

vi.mock('../src/services/storage.service', () => ({
  getExperiment: vi.fn(async (experimentId: string) => ({
    id: experimentId,
    name: 'Agent API Test',
    status: 'SETUP',
    config,
  })),
  saveExperiment: vi.fn(async () => {}),
  saveGameResult: vi.fn(async () => {}),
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

  it('waitForChange returns at once when the phase changed since the seat last looked', async () => {
    const room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-api' } as any);
    room.state.currentRound = 1;
    room.state.phase = 'communication';
    room.state.phaseEndsAt = Date.now() + 30_000;

    // The agent ends its turn and sees communication...
    expect((await endTurn(tokens.player_0)).ok).toBe(true);
    // ...then the phase moves on before it calls wait_for_next_phase.
    room.state.phase = 'action';
    const t0 = Date.now();
    const w = await waitForChange(tokens.player_0, 5_000);
    expect(w.changed).toBe(true);
    expect(w.state.phase).toBe('action');
    expect(Date.now() - t0).toBeLessThan(1_000);

    // Having now seen 'action', the next wait blocks until a real change.
    const w2 = await waitForChange(tokens.player_0, 300);
    expect(w2.changed).toBe(false);
  });

  it('a message after end_turn wakes the wait (reason "message") and can be answered without undoing end_turn', async () => {
    const room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-api' } as any);
    room.state.currentRound = 1;
    room.state.phase = 'communication';
    room.state.phaseEndsAt = Date.now() + 30_000;

    const ended = await endTurn(tokens.player_1);
    expect(ended.ok && ended.state.next).toMatch(/send_message/);

    setTimeout(() => {
      room.sendChatFrom('player_0', 'player_1', 'still there?');
    }, 50);
    const t0 = Date.now();
    const w = await waitForChange(tokens.player_1, 60_000);
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(w).toMatchObject({ changed: true, reason: 'message' });
    expect(w.newMessages).toEqual([expect.objectContaining({ from: 'player_0', to: 'player_1', text: 'still there?' })]);
    expect(w.state.phase).toBe('communication');
    expect(w.state.endedTurn).toBe(true);

    const replied = await sendMessage(tokens.player_1, 'player_0', 'yes, C again');
    expect(replied.ok).toBe(true);
    expect(replied.ok && replied.state.endedTurn).toBe(true);

    // A message that arrives while the seat is not waiting is reported by its next wait at once.
    await room.sendChatFrom('player_0', 'player_1', 'great');
    await room.sendChatFrom('player_2', 'player_1', 'me too');
    const w2 = await waitForChange(tokens.player_1, 60_000);
    expect(w2.reason).toBe('message');
    expect(w2.newMessages.map((m) => m.text)).toEqual(['great', 'me too']);

    // Nothing new: times out with no new messages.
    const w3 = await waitForChange(tokens.player_1, 300);
    expect(w3).toMatchObject({ changed: false, reason: 'timeout', newMessages: [] });

    // A phase change is reported as such.
    room.state.phase = 'action';
    const w4 = await waitForChange(tokens.player_1, 5_000);
    expect(w4).toMatchObject({ changed: true, reason: 'phase', newMessages: [] });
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

  it('plays a full agent-timing game headless through the API', async () => {
    const saved = { ...config };
    Object.assign(config, { timing: 'agent', communicationDuration: 20_000, actionDuration: 20_000 });
    try {
      const room = new GameRoom();
      await room.onCreate({ experimentId: 'exp-api', headless: true } as any);
      const t0 = Date.now();
      const play = async (token: string, action: 'C' | 'D') => {
        let state = await getState(token);
        while (!state.gameOver) {
          if (state.phase === 'communication' && !state.endedTurn) {
            await sendMessage(token, state.otherPlayers[0], `round ${state.round}`);
            await endTurn(token);
          } else if (state.phase === 'action' && !state.actionSubmitted) {
            await writeNote(token, `playing ${action}`);
            await submitAction(token, action);
          }
          state = (await waitForChange(token, 10_000)).state;
        }
        return state;
      };
      const [s0, s1] = await Promise.all([play(tokens.player_0, 'C'), play(tokens.player_1, 'D')]);
      expect(Date.now() - t0).toBeLessThan(15_000); // phases ended early, not at 20 s each
      expect(s0.pastRounds.length).toBe(2);
      expect(s1.pastRounds[0].actions).toMatchObject({ player_0: 'C', player_1: 'D' });

      const lines = readFileSync(path.join(logDir, 'games', 'exp-api.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      const types = lines.map((l) => l.type);
      expect(types).toContain('end_turn');
      expect(types).toContain('game_end');
      expect(lines.filter((l) => l.type === 'note')).toHaveLength(4);
    } finally {
      for (const k of Object.keys(config)) delete (config as any)[k];
      Object.assign(config, saved);
    }
  }, 30_000);

  it('agent timing: a seat woken by a message after end_turn can reply, and the phase still ends', async () => {
    const saved = { ...config };
    Object.assign(config, { timing: 'agent', communicationDuration: 20_000, actionDuration: 20_000 });
    try {
      const room = new GameRoom();
      await room.onCreate({ experimentId: 'exp-api', headless: true } as any);
      const t0 = Date.now();
      // player_0 ends its turn at once and only answers messages it is woken by.
      const quiet = async (token: string) => {
        let state = await getState(token);
        const wakes: string[] = [];
        while (!state.gameOver) {
          if (state.phase === 'communication' && !state.endedTurn) await endTurn(token);
          else if (state.phase === 'action' && !state.actionSubmitted) await submitAction(token, 'C');
          const w = await waitForChange(token, 10_000);
          state = w.state;
          if (w.reason === 'message' && state.phase === 'communication') {
            wakes.push(w.newMessages.map((m) => m.text).join(','));
            const r = await sendMessage(token, w.newMessages[0].from, `reply r${state.round}`);
            expect(r.ok).toBe(true);
          }
        }
        return { state, wakes };
      };
      // player_1 asks a question and keeps the chat open until the answer comes.
      const asker = async (token: string) => {
        let state = await getState(token);
        let asked = -1;
        while (!state.gameOver) {
          if (state.phase === 'communication' && !state.endedTurn) {
            if (asked !== state.round) {
              await sendMessage(token, 'player_0', `deal r${state.round}?`);
              asked = state.round;
            }
            const answered = state.messages.some((m) => m.from === 'player_0' && m.round === state.round);
            if (answered) await endTurn(token);
          } else if (state.phase === 'action' && !state.actionSubmitted) {
            await submitAction(token, 'C');
          }
          state = (await waitForChange(token, 10_000)).state;
        }
        return state;
      };
      const [q, s1] = await Promise.all([quiet(tokens.player_0), asker(tokens.player_1)]);
      expect(Date.now() - t0).toBeLessThan(15_000); // no phase ran to its 20 s deadline
      expect(q.wakes).toEqual(['deal r1?', 'deal r2?']);
      expect(s1.pastRounds.length).toBe(2);
      const lines = readFileSync(path.join(logDir, 'games', 'exp-api.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      const run = lines.slice(lines.map((l) => l.type).lastIndexOf('game_start'));
      const chats = run.filter((l) => l.type === 'chat').map((l) => `${l.round}:${l.from}:${l.content}`);
      expect(chats).toEqual([
        '1:player_1:deal r1?',
        '1:player_0:reply r1',
        '2:player_1:deal r2?',
        '2:player_0:reply r2',
      ]);
      expect(run.filter((l) => l.type === 'timeout')).toHaveLength(0);
    } finally {
      for (const k of Object.keys(config)) delete (config as any)[k];
      Object.assign(config, saved);
    }
  }, 30_000);

  it('stores private notes per seat', async () => {
    expect((await writeNote(tokens.player_0, 'player_1 promised C')).ok).toBe(true);
    expect(await writeNote(tokens.player_0, '  ')).toMatchObject({ ok: false });
    expect((await readNotes(tokens.player_0)).map((n) => n.text)).toEqual(['player_1 promised C']);
    expect(await readNotes(tokens.player_1)).toEqual([]);
  });
});
