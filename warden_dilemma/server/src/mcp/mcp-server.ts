/**
 * MCP server for agent seats
 *
 * Streamable HTTP endpoint at /warden_dilemma/mcp. Every request carries
 * `Authorization: Bearer <agent token>`; the token picks the game and the
 * seat. The server is stateless: each POST gets a fresh McpServer bound to
 * that token, and all game state lives in the GameRoom (via agent-api.ts).
 */

import type { Express, Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod/v4';
import {
  AgentApiError,
  endTurn,
  getState,
  readNotes,
  sendMessage,
  submitAction,
  waitForChange,
  writeNote,
  type AgentActionResult,
} from '../agents/agent-api';
import { resolveAgentToken } from '../agents/agent-registry';
import { logger } from '../services/logger.service';

export const MCP_PATH = '/warden_dilemma/mcp';

export const RULES_TEXT = `Warden's Dilemma: an N-player iterated prisoner's dilemma. You hold one seat.

Each round has four phases:
1. announcement: a new payoff matrix is shown.
2. communication: you may send private 1:1 messages (send_message). Nobody else sees them. Call end_turn when you are done talking. If someone writes to you after that, you can still reply until the chat closes.
3. action: choose C (cooperate), D (defect) or OPT_OUT with submit_action. Choices are secret until the round ends.
4. revelation: everyone's actions, payoffs and scores are shown.

Payoffs: let k be how many OTHER players choose C (players who opt out do not count). If you play C you get cooperate[k]; if you play D you get defect[k]. OPT_OUT gives the fixed optOut payoff and uses one of your limited refusals. If you do not act in time you are opted out without using a refusal.

Promises in chat are not binding. Your goal is the highest total score over all rounds.

How to play: call get_state, act when the phase allows it, then call wait_for_next_phase to wait without spending effort. It also returns when a new private message reaches you (reason "message", with newMessages), so you can answer it in the same phase. Repeat until gameOver is true. write_note/read_notes keep private memory across rounds.`;

function text(value: unknown, isError = false) {
  return {
    content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }],
    ...(isError ? { isError: true } : {}),
  };
}

function actionResult(result: AgentActionResult) {
  return result.ok
    ? text({ ok: true, state: result.state })
    : text({ ok: false, error: result.error, state: result.state }, true);
}

async function guarded<T>(fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AgentApiError) return text({ ok: false, error: error.message }, true);
    logger.error('MCP tool failed', error as Error);
    return text({ ok: false, error: 'Internal error' }, true);
  }
}

/** One MCP server bound to one agent token. */
export function createGameMcpServer(token: string): McpServer {
  const server = new McpServer(
    { name: 'warden-dilemma', version: '0.1.0' },
    { instructions: RULES_TEXT }
  );

  server.registerTool(
    'get_state',
    {
      description:
        'Current game state: round, phase, seconds left, your id, other players, payoff matrix and rule, scores, refusals left, past rounds and your private messages.',
      inputSchema: {},
    },
    async () => guarded(async () => text(await getState(token)))
  );

  server.registerTool(
    'send_message',
    {
      description: 'Send a private message to one other player. Only in the communication phase; it still works after end_turn, e.g. to answer a message that arrived later.',
      inputSchema: {
        to: z.string().describe('Player id, e.g. "player_1"'),
        text: z.string().min(1).max(2000).describe('Message text'),
      },
    },
    async ({ to, text: body }) => guarded(async () => actionResult(await sendMessage(token, to, body)))
  );

  server.registerTool(
    'end_turn',
    {
      description: "Say you are done talking this round. The chat ends early once every agent has done this. You can still answer later messages with send_message while the chat is open; that does not undo end_turn.",
      inputSchema: {},
    },
    async () => guarded(async () => actionResult(await endTurn(token)))
  );

  server.registerTool(
    'submit_action',
    {
      description: 'Choose your action for this round: C (cooperate), D (defect) or OPT_OUT. Only in the action phase, once per round.',
      inputSchema: {
        action: z.enum(['C', 'D', 'OPT_OUT']),
      },
    },
    async ({ action }) => guarded(async () => actionResult(await submitAction(token, action)))
  );

  server.registerTool(
    'wait_for_next_phase',
    {
      description:
        'Block until something changed since you last saw the state, then return the new state with `reason`: "phase" (new phase or round), "message" (a new private message to you; the phase is unchanged), "game_over" or "timeout" (changed=false). `newMessages` lists the messages to you that you had not seen. In the communication phase a new message wakes you even after end_turn, and you can still answer it with send_message until the chat closes (no need to call end_turn again). Call end_turn before waiting in the communication phase, or the chat runs to its deadline.',
      inputSchema: {
        timeout_seconds: z.number().min(1).max(120).optional().describe('Max seconds to wait (default 60, max 120)'),
      },
    },
    async ({ timeout_seconds }) =>
      guarded(async () => {
        const { changed, reason, newMessages, state } = await waitForChange(token, (timeout_seconds ?? 60) * 1000);
        return text({ changed, reason, newMessages, ...state });
      })
  );

  server.registerTool(
    'write_note',
    {
      description: 'Save a private note to yourself (only you can read it).',
      inputSchema: { text: z.string().min(1).max(4000) },
    },
    async ({ text: body }) =>
      guarded(async () => {
        const result = await writeNote(token, body);
        return result.ok ? text({ ok: true }) : text({ ok: false, error: result.error }, true);
      })
  );

  server.registerTool(
    'read_notes',
    {
      description: 'Read your private notes, oldest first.',
      inputSchema: {},
    },
    async () => guarded(async () => text({ notes: await readNotes(token) }))
  );

  server.registerResource(
    'rules',
    'warden://rules',
    { title: "Warden's Dilemma rules", description: 'How the game works', mimeType: 'text/plain' },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: RULES_TEXT }] })
  );

  server.registerPrompt(
    'rules',
    { title: "Warden's Dilemma rules", description: 'The rules of the game, as a user message' },
    () => ({ messages: [{ role: 'user', content: { type: 'text', text: RULES_TEXT } }] })
  );

  return server;
}

function bearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
}

function jsonRpcError(res: Response, status: number, message: string) {
  res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

/**
 * Mount the MCP endpoint on the Express app.
 *
 * The token goes in `Authorization: Bearer <token>`. For MCP clients that
 * cannot send headers (e.g. ACP agents bridged by inspect_swe, which drop
 * them), `POST /warden_dilemma/mcp/<token>` works too.
 */
export function registerMcp(app: Express): void {
  const handle = async (req: Request, res: Response) => {
    const token = bearerToken(req) ?? (req.params.token ? String(req.params.token) : undefined);
    if (!token || !resolveAgentToken(token)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="warden_dilemma"');
      jsonRpcError(res, 401, 'Missing or unknown agent token (Authorization: Bearer <token>)');
      return;
    }

    const server = createGameMcpServer(token);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      logger.error('MCP request failed', error as Error);
      if (!res.headersSent) jsonRpcError(res, 500, 'Internal server error');
    }
  };
  app.post(MCP_PATH, handle);
  app.post(`${MCP_PATH}/:token`, handle);

  // Stateless server: no standalone SSE stream and no sessions to delete.
  const notAllowed = (_req: Request, res: Response) => {
    res.setHeader('Allow', 'POST');
    jsonRpcError(res, 405, 'Method not allowed');
  };
  app.get(MCP_PATH, notAllowed);
  app.delete(MCP_PATH, notAllowed);
  app.get(`${MCP_PATH}/:token`, notAllowed);
  app.delete(`${MCP_PATH}/:token`, notAllowed);
}
