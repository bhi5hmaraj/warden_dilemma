import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

process.env.WD_LOG_DIR = mkdtempSync(path.join(tmpdir(), 'wd-mcp-'));

const config = {
  numPlayers: 2,
  numRounds: 1,
  maxRefusals: 1,
  announcementDuration: 10,
  communicationDuration: 20_000,
  actionDuration: 20_000,
  revelationDuration: 10,
  timing: 'agent',
  payoffOrdering: { order: [] },
  payoffBounds: { min: -10, max: 10 },
  payoffGenerator: { type: 'preset', preset: 'static' },
  players: [
    { slot: 0, type: 'agent' },
    { slot: 1, type: 'agent' },
  ],
};

vi.mock('../src/services/storage.service', () => ({
  getExperiment: vi.fn(async (experimentId: string) => ({
    id: experimentId,
    name: 'MCP Test',
    status: 'SETUP',
    config,
  })),
  saveExperiment: vi.fn(async () => {}),
  saveGameResult: vi.fn(async () => {}),
}));

import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { registerMcp, MCP_PATH } from '../src/mcp/mcp-server';
import { issueAgentTokens, resetAgentRegistry } from '../src/agents/agent-registry';
import { GameRoom } from '../src/rooms/GameRoom';

let server: Server;
let url: URL;
let tokens: Record<string, string>;

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '0.0.0' });
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result: any = await client.callTool({ name, arguments: args });
  return { isError: !!result.isError, data: JSON.parse(result.content[0].text) };
}

beforeAll(async () => {
  resetAgentRegistry();
  tokens = issueAgentTokens('exp-mcp', config as any);
  const app = express();
  app.use(express.json());
  registerMcp(app);
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}${MCP_PATH}`);
});

afterAll(() => {
  server?.close();
});

describe('MCP server', () => {
  it('rejects requests without a valid token', async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    await expect(connect('bad-token')).rejects.toThrow();
  });

  it('accepts the token in the URL path for clients that cannot send headers', async () => {
    const client = new Client({ name: 'test-path', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url.href}/${tokens.player_1}`)));
    const state = await call(client, 'get_state');
    expect(state.data.playerId ?? state.data.you).toBeDefined();
    await client.close();
    const bad = await fetch(`${url.href}/nope`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(bad.status).toBe(401);
  });

  it('lists the tools, rules resource and prompt, with instructions', async () => {
    const client = await connect(tokens.player_0);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(
      ['end_turn', 'get_state', 'read_notes', 'send_message', 'submit_action', 'wait_for_next_phase', 'write_note'].sort()
    );
    expect(client.getInstructions()).toMatch(/cooperate\[k\]/);
    const rules = await client.readResource({ uri: 'warden://rules' });
    expect((rules.contents[0] as any).text).toMatch(/Warden's Dilemma/);
    const prompt = await client.getPrompt({ name: 'rules' });
    expect(prompt.messages.length).toBe(1);
    await client.close();
  });

  it('plays a one-round game between two MCP clients', async () => {
    const room = new GameRoom();
    await room.onCreate({ experimentId: 'exp-mcp', headless: true } as any);

    const play = async (token: string, action: 'C' | 'D') => {
      const client = await connect(token);
      let { data: state } = await call(client, 'get_state');
      expect(state.payoffRule).toMatch(/cooperate\[k\]/);
      let guard = 0;
      while (!state.gameOver && guard++ < 50) {
        if (state.phase === 'communication' && !state.endedTurn) {
          const sent = await call(client, 'send_message', { to: state.otherPlayers[0], text: `I play ${action}` });
          expect(sent.isError).toBe(false);
          await call(client, 'end_turn');
        } else if (state.phase === 'action' && !state.actionSubmitted) {
          expect((await call(client, 'write_note', { text: `chose ${action}` })).isError).toBe(false);
          const wrong = await call(client, 'send_message', { to: state.otherPlayers[0], text: 'late' });
          expect(wrong.isError).toBe(true);
          expect((await call(client, 'submit_action', { action })).isError).toBe(false);
        }
        state = (await call(client, 'wait_for_next_phase', { timeout_seconds: 10 })).data;
        expect(['phase', 'message', 'game_over', 'timeout']).toContain(state.reason);
        expect(Array.isArray(state.newMessages)).toBe(true);
      }
      const notes = (await call(client, 'read_notes')).data.notes;
      await client.close();
      return { state, notes };
    };

    const [a, b] = await Promise.all([play(tokens.player_0, 'C'), play(tokens.player_1, 'D')]);
    expect(a.state.gameOver).toBe(true);
    expect(a.state.pastRounds[0].actions).toEqual({ player_0: 'C', player_1: 'D' });
    expect(b.state.messages.map((m: any) => m.text)).toContain('I play C');
    expect(a.notes.map((n: any) => n.text)).toEqual(['chose C']);
  }, 30_000);

  it('rejects a bad action value', async () => {
    const client = await connect(tokens.player_0);
    const result: any = await client.callTool({ name: 'submit_action', arguments: { action: 'X' } });
    expect(result.isError).toBe(true);
    await client.close();
  });
});
