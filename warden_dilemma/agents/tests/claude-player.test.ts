import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { parseState, runClaudePlayer, type CreateMessage } from '../src/claude-player.js';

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
