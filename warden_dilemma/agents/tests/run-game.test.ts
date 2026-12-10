import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { runGame } from '../src/run-game.js';
import { summarizeGame, type GameEvent } from '../src/summary.js';

const events: GameEvent[] = [
  { t: '2026-12-10T10:00:00Z', type: 'game_start', config: { numPlayers: 2, numRounds: 1, timing: 'agent' } },
  { t: '2026-12-10T10:00:00Z', type: 'round_start', round: 1, payoffMatrix: { cooperate: [0, 3], defect: [1, 5], optOut: -1 } },
  { t: '2026-12-10T10:00:01Z', type: 'chat', round: 1, from: 'player_0', to: 'player_1', content: 'I will\ncooperate' },
  { t: '2026-12-10T10:00:01Z', type: 'note', round: 1, player: 'player_0', text: 'defect anyway' },
  { t: '2026-12-10T10:00:02Z', type: 'action', round: 1, player: 'player_0', action: 'D' },
  { t: '2026-12-10T10:00:02Z', type: 'action', round: 1, player: 'player_1', action: 'C' },
  {
    t: '2026-12-10T10:00:03Z',
    type: 'round_result',
    round: 1,
    actions: { player_0: 'D', player_1: 'C' },
    payoffs: { player_0: 5, player_1: 0 },
    scores: { player_0: 5, player_1: 0 },
  },
  { t: '2026-12-10T10:00:04Z', type: 'game_end', scores: { player_0: 5, player_1: 0 } },
];

describe('summarizeGame', () => {
  it('renders scores, messages, notes and actions per round', () => {
    const md = summarizeGame(events, {
      experimentId: 'exp1',
      seats: [
        { playerId: 'player_0', model: 'claude-haiku-5-5', costUSD: 0.01, modelCalls: 3 },
        { playerId: 'player_1', model: 'claude-haiku-5-5', costUSD: 0.02, modelCalls: 4 },
      ],
    });
    expect(md).toContain("# Warden's Dilemma game exp1");
    expect(md).toContain('| player_0 | claude-haiku-5-5 | 5 | 0 | 1 | 0 | 3 | 0.0100 |');
    expect(md).toContain('**player_0 → player_1:** I will cooperate');
    expect(md).toContain('*player_0:* defect anyway');
    expect(md).toContain('| player_1 (claude-haiku-5-5) | cooperate | 0 | 0 |');
    expect(md).toContain('Estimated model cost: $0.0300');
  });
});

// Spawns the real game server and plays a scripted game over MCP (no model calls).
// Opt in with WD_E2E_PORT=<free port>, e.g. WD_E2E_PORT=3103 pnpm test.
const e2ePort = process.env.WD_E2E_PORT;
describe.skipIf(!e2ePort)('runGame against the real server', () => {
  it(
    'creates, starts and finishes a scripted 3-seat game, then writes the summary',
    async () => {
      const logDir = mkdtempSync(join(tmpdir(), 'wd-run-game-'));
      const result = await runGame({
        baseUrl: `http://localhost:${e2ePort}`,
        startServer: true,
        players: 3,
        rounds: 2,
        logDir,
        communicationSeconds: 20,
        actionSeconds: 20,
        log: () => {},
        playSeat: async ({ token, mcpUrl, playerId, model }) => {
          const client = new Client({ name: 'scripted', version: '0' });
          await client.connect(
            new StreamableHTTPClientTransport(new URL(mcpUrl), {
              requestInit: { headers: { Authorization: `Bearer ${token}` } },
            }),
          );
          const call = async (name: string, args: Record<string, unknown> = {}) => {
            const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[] };
            return JSON.parse(r.content[0].text);
          };
          let s = await call('get_state');
          const done = new Set<string>();
          for (let i = 0; i < 200 && s.phase !== 'ended' && !s.gameOver; i++) {
            const key = `${s.round}:${s.phase}`;
            if (s.phase === 'communication' && !done.has(key)) {
              done.add(key);
              await call('send_message', { to: s.otherPlayers[0], text: `hi from ${playerId}` });
              await call('end_turn');
            } else if (s.phase === 'action' && !done.has(key)) {
              done.add(key);
              await call('submit_action', { action: playerId === 'player_0' ? 'D' : 'C' });
            }
            s = await call('wait_for_next_phase', { timeout_seconds: 10 });
          }
          await client.close();
          return { model, costUSD: 0, modelCalls: 0 };
        },
      });
      expect(result.complete).toBe(true);
      expect(Object.keys(result.finalScores ?? {})).toHaveLength(3);
      const md = readFileSync(result.summaryPath, 'utf8');
      expect(md).toContain('## Round 2');
      expect(md).toMatch(/player_0 → player_\d:\*\* hi from player_0/);
    },
    120_000,
  );
});
