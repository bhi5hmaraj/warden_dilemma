import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { fingerprint, parseState, runClaudePlayer, type CreateMessage } from '../src/claude-player.js';

const PHASES = ['announcement', 'communication', 'action', 'revelation'] as const;

/** A tiny fake of the game's MCP tools: one agent seat, the others never act. */
function fakeGame(totalRounds: number) {
  let round = 1;
  let p = 0;
  let ended = false;
  const chats: Array<{ from: string; to: string; text: string; round: number }> = [];
  const actions: Array<{ round: number; action: string }> = [];
  const calls: string[] = [];
  const notes: string[] = [];
  const advance = () => {
    if (ended) return;
    p++;
    if (p >= PHASES.length) {
      p = 0;
      round++;
      if (round > totalRounds) ended = true;
    }
  };
  const state = () => ({
    experimentId: 'exp1',
    playerId: 'player_1',
    otherPlayers: ['player_2'],
    round: Math.min(round, totalRounds),
    totalRounds,
    phase: ended ? 'ended' : PHASES[p],
    secondsLeft: Math.floor(Math.random() * 100),
    chats,
    actions,
  });
  const server = new Server({ name: 'fake-warden', version: '0' }, { capabilities: { tools: {} }, instructions: 'FAKE RULES' });
  const tool = (name: string, properties: Record<string, unknown> = {}) => ({
    name,
    description: name,
    inputSchema: { type: 'object' as const, properties },
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      tool('get_state'),
      tool('send_message', { to: { type: 'string' }, text: { type: 'string' } }),
      tool('end_turn'),
      tool('submit_action', { action: { type: 'string', enum: ['C', 'D', 'OPT_OUT'] } }),
      tool('wait_for_next_phase', { timeout_seconds: { type: 'number' } }),
      tool('write_note', { text: { type: 'string' } }),
      tool('read_notes'),
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name } = req.params;
    const args = (req.params.arguments ?? {}) as Record<string, string>;
    calls.push(`${round}:${ended ? 'ended' : PHASES[p]}:${name}`);
    const text = (t: unknown) => ({ content: [{ type: 'text' as const, text: typeof t === 'string' ? t : JSON.stringify(t) }] });
    switch (name) {
      case 'get_state':
        return text(state());
      case 'send_message':
        if (PHASES[p] !== 'communication') return { ...text('not in communication'), isError: true };
        chats.push({ from: 'player_1', to: args.to, text: args.text, round });
        return text('sent');
      case 'end_turn':
        if (PHASES[p] === 'communication') advance();
        return text('ok');
      case 'submit_action':
        if (PHASES[p] !== 'action') return { ...text('not in action'), isError: true };
        actions.push({ round, action: args.action });
        advance();
        return text('submitted');
      case 'wait_for_next_phase':
        if (PHASES[p] === 'announcement' || PHASES[p] === 'revelation') advance();
        return text(state());
      case 'write_note':
        notes.push(args.text);
        return text('saved');
      case 'read_notes':
        return text(notes.length ? notes.join('\n') : '(no notes)');
      default:
        return { ...text('unknown tool'), isError: true };
    }
  });
  return { server, calls, chats, actions, notes };
}

function toolUse(id: string, name: string, input: Record<string, unknown> = {}): Anthropic.Messages.ToolUseBlock {
  return { type: 'tool_use', id, name, input } as Anthropic.Messages.ToolUseBlock;
}

function reply(content: Anthropic.Messages.ContentBlock[]): Anthropic.Messages.Message {
  return {
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: 'fake',
    content,
    stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 20 },
  } as unknown as Anthropic.Messages.Message;
}

describe('parseState', () => {
  it('reads plain JSON, wrapped JSON and nested state', () => {
    expect(parseState('{"phase":"action","round":2}')?.phase).toBe('action');
    expect(parseState('State: {"phase":"ended"} done')?.phase).toBe('ended');
    expect(parseState('{"changed":true,"state":{"phase":"communication"}}')?.phase).toBe('communication');
    expect(parseState('no json')).toBeNull();
  });
});

describe('fingerprint', () => {
  it('ignores the clock and the wait metadata, so a timed-out wait is not a change', () => {
    const state = { round: 1, phase: 'communication', secondsLeft: 50, messages: [] };
    const timedOut = { changed: false, reason: 'timeout', newMessages: [], ...state, secondsLeft: 20 };
    expect(fingerprint(timedOut)).toBe(fingerprint(state));
    expect(fingerprint({ ...state, messages: [{ text: 'hi' }] })).not.toBe(fingerprint(state));
  });
});

describe('runClaudePlayer', () => {
  it('plays a full fake game through MCP tools', async () => {
    const game = fakeGame(2);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await game.server.connect(b);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(a);

    const systems: string[] = [];
    let n = 0;
    const createMessage: CreateMessage = async (params) => {
      systems.push(String(params.system));
      const first = String(params.messages[0].content);
      const steps = params.messages.length; // 1 on the first call of a phase
      n++;
      if (first.includes('phase: communication')) {
        if (first.includes('Round 1 ')) {
          if (steps === 1) return reply([toolUse(`t${n}a`, 'send_message', { to: 'player_2', text: 'cooperate?' }), toolUse(`t${n}b`, 'end_turn')]);
          return reply([toolUse(`t${n}`, 'wait_for_next_phase', { timeout_seconds: 5 })]);
        }
        // Round 2: answer with text only; the harness must end the turn itself.
        return reply([{ type: 'text', text: 'Nothing to say.', citations: null } as Anthropic.Messages.TextBlock]);
      }
      if (first.includes('phase: action')) {
        if (steps === 1) return reply([toolUse(`t${n}a`, 'write_note', { text: `round plan ${n}` }), toolUse(`t${n}b`, 'submit_action', { action: 'C' })]);
        return reply([toolUse(`t${n}`, 'wait_for_next_phase', { timeout_seconds: 5 })]);
      }
      throw new Error(`unexpected prompt: ${first.slice(0, 80)}`);
    };

    const logDir = mkdtempSync(join(tmpdir(), 'wd-player-'));
    const result = await runClaudePlayer({ client, createMessage, logDir, log: () => {}, waitSeconds: 1 });

    expect(result.error).toBeUndefined();
    expect(result.finalState?.phase).toBe('ended');
    expect(result.playerId).toBe('player_1');
    expect(game.actions.map((x) => x.action)).toEqual(['C', 'C']);
    expect(game.chats).toHaveLength(1);
    expect(game.notes).toHaveLength(2);
    expect(game.calls).toContain('2:communication:end_turn');
    expect(systems[0]).toContain('FAKE RULES');
    expect(systems[0]).toContain('player_1');
    // The model is never called in announcement or revelation phases.
    expect(result.modelCalls).toBe(7);
    expect(result.usage.input_tokens).toBe(700);
    expect(result.transcriptPath).toBe(join(logDir, 'players', 'exp1-player_1.jsonl'));
    const lines = readFileSync(result.transcriptPath!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0].type).toBe('tool_result');
    expect(lines.some((l) => l.type === 'start')).toBe(true);
    expect(lines.at(-1).type).toBe('end');
    expect(lines.filter((l) => l.type === 'phase_start')).toHaveLength(4);
    await client.close();
  });
});

/**
 * A fake where the chat stays open after end_turn (as in a game with a human):
 * round 1, a message arrives while the player waits; round 2, it arrives just as
 * the player ends its turn (it is in the end_turn result, not in a later wait).
 */
function openChatGame(totalRounds: number) {
  let round = 1;
  let phase: 'communication' | 'action' | 'ended' = 'communication';
  let endedTurn = false;
  let woke = false;
  const messages: Array<{ round: number; from: string; to: string; text: string; at: string }> = [];
  const replies: Array<{ round: number; phase: string; text: string }> = [];
  const incoming = (text: string) =>
    messages.push({ round, from: 'player_0', to: 'player_1', text, at: `t${messages.length}` });
  const state = () => ({ playerId: 'player_1', experimentId: 'exp2', round, totalRounds, phase, endedTurn, messages: [...messages], secondsLeft: 30 });
  const server = new Server({ name: 'fake-open-chat', version: '0' }, { capabilities: { tools: {} }, instructions: 'FAKE RULES' });
  const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object' as const, properties: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: ['get_state', 'send_message', 'end_turn', 'submit_action', 'wait_for_next_phase'].map(tool),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const args = (req.params.arguments ?? {}) as Record<string, string>;
    const text = (t: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(t) }] });
    switch (req.params.name) {
      case 'get_state':
        return text(state());
      case 'send_message':
        if (phase !== 'communication') return { ...text({ ok: false }), isError: true };
        messages.push({ round, from: 'player_1', to: args.to, text: args.text, at: `t${messages.length}` });
        replies.push({ round, phase, text: args.text });
        return text({ ok: true, state: state() });
      case 'end_turn':
        endedTurn = true;
        if (round === 2 && !woke) {
          woke = true;
          incoming('late in round 2?');
        }
        return text({ ok: true, state: state() });
      case 'submit_action':
        return text({ ok: true, state: state() });
      case 'wait_for_next_phase':
        if (phase === 'communication' && round === 1 && !woke) {
          woke = true;
          incoming('are you there?');
        } else if (phase === 'communication') {
          phase = 'action';
        } else if (phase === 'action') {
          round++;
          woke = false;
          endedTurn = false;
          phase = round > totalRounds ? 'ended' : 'communication';
          if (phase === 'ended') round = totalRounds;
        }
        return text(state());
      default:
        return { ...text('unknown'), isError: true };
    }
  });
  return { server, replies };
}

function lastUserText(params: Parameters<CreateMessage>[0]): string {
  const last = params.messages.at(-1)!;
  if (typeof last.content === 'string') return last.content;
  return last.content
    .map((b) => (b.type === 'tool_result' ? (typeof b.content === 'string' ? b.content : JSON.stringify(b.content)) : JSON.stringify(b)))
    .join('\n');
}

describe('runClaudePlayer, chat still open after end_turn', () => {
  it('wakes the model on a new message and lets it reply in the same communication phase', async () => {
    const game = openChatGame(2);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await game.server.connect(b);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(a);

    const notes: string[] = [];
    let n = 0;
    const createMessage: CreateMessage = async (params) => {
      n++;
      const first = String(params.messages[0].content);
      const last = lastUserText(params);
      if (first.includes('phase: communication')) {
        if (last.includes('New message')) {
          notes.push(last.slice(0, last.indexOf('\n\n')));
          return reply([toolUse(`t${n}a`, 'send_message', { to: 'player_0', text: 'yes, I am here' }), toolUse(`t${n}b`, 'wait_for_next_phase')]);
        }
        return reply([toolUse(`t${n}a`, 'end_turn'), toolUse(`t${n}b`, 'wait_for_next_phase')]);
      }
      if (params.messages.length === 1) return reply([toolUse(`t${n}a`, 'submit_action', { action: 'C' }), toolUse(`t${n}b`, 'wait_for_next_phase')]);
      throw new Error('unexpected extra action step');
    };

    const logDir = mkdtempSync(join(tmpdir(), 'wd-player-'));
    const result = await runClaudePlayer({ client, createMessage, logDir, log: () => {}, waitSeconds: 1 });

    expect(result.error).toBeUndefined();
    expect(result.finalState?.phase).toBe('ended');
    // Each round's reply went out during that round's communication phase.
    expect(game.replies).toEqual([
      { round: 1, phase: 'communication', text: 'yes, I am here' },
      { round: 2, phase: 'communication', text: 'yes, I am here' },
    ]);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain('from player_0: "are you there?"');
    expect(notes[0]).toContain('about 30 s left');
    expect(notes[1]).toContain('from player_0: "late in round 2?"');
    // 2 rounds x (comm: end_turn, reply; action: submit) = 6 model calls.
    expect(result.modelCalls).toBe(6);
    const lines = readFileSync(result.transcriptPath!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.filter((l) => l.type === 'woken').map((l) => l.round)).toEqual([1, 2]);
    await client.close();
  });
});
