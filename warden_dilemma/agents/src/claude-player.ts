/**
 * Claude player for Warden's Dilemma.
 *
 * Connects to the game's MCP server with an agent token, lists the tools and
 * plays a whole game with an Anthropic tool-use loop.
 *
 * To keep each prompt short, the conversation is reset at every phase in which
 * the player has to act (communication, action): the model sees the rules, the
 * current state and its own notes, and acts. Announcement and revelation
 * phases, and any waiting, are handled by the harness without calling the model.
 *
 * In the communication phase a new private message wakes the player even after
 * it called end_turn: the harness gives the model another turn, with the new
 * messages spelled out, so it can answer while the chat is still open.
 *
 * CLI:
 *   tsx src/claude-player.ts --token <agent token> [--url http://localhost:3101/warden_dilemma/mcp]
 *     [--model haiku|sonnet|<model id>] [--log-dir ./logs] [--experiment <id>] [--player <id>] [--quiet]
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadEnvKeys } from './env.js';
import { addUsage, emptyUsage, estimateCostUSD, resolveModel, type TokenUsage } from './models.js';

type Message = Anthropic.Messages.Message;
type MessageParam = Anthropic.Messages.MessageParam;
type CreateParams = Anthropic.Messages.MessageCreateParamsNonStreaming;
export type CreateMessage = (params: CreateParams) => Promise<Message>;

export interface ClaudePlayerOptions {
  /** MCP endpoint, e.g. http://localhost:3101/warden_dilemma/mcp */
  mcpUrl?: string;
  /** Agent token from POST /warden_dilemma/api/experiments (agentTokens). */
  token?: string;
  /** Model id or alias (haiku, sonnet, opus). Default claude-haiku-5-5. */
  model?: string;
  /** Base log dir; the transcript goes to <logDir>/players/<experimentId>-<player>.jsonl. Default $WD_LOG_DIR or ./logs. */
  logDir?: string;
  /** Override ids used for the transcript file name (otherwise taken from get_state). */
  experimentId?: string;
  playerId?: string;
  /** Model calls allowed per phase. Default 12. */
  maxStepsPerPhase?: number;
  /** Extra model calls granted each time a new message arrives mid-chat. Default 4 (at most 3x maxStepsPerPhase in all). */
  stepsPerMessage?: number;
  /** max_tokens per model call. Default 1024. */
  maxTokens?: number;
  /** timeout_seconds passed to wait_for_next_phase. Default 60. */
  waitSeconds?: number;
  /** Stop playing after this many minutes. Default 60. */
  maxMinutes?: number;
  /** Anthropic API key; default ANTHROPIC_API_KEY (also read from ~/.env). */
  apiKey?: string;
  /** Inject a connected MCP client (tests, in-process use). */
  client?: Client;
  /** Inject the model call (tests). */
  createMessage?: CreateMessage;
  /** Progress lines; default writes to stderr. Pass () => {} to silence. */
  log?: (line: string) => void;
}

export interface ClaudePlayerResult {
  experimentId: string;
  playerId: string;
  model: string;
  finalState: GameStateLike | null;
  usage: TokenUsage;
  costUSD: number;
  modelCalls: number;
  toolCalls: number;
  transcriptPath: string | null;
  error?: string;
}

/** The fields of the get_state JSON that the harness reads. Everything else is passed to the model as is. */
export interface GameStateLike {
  experimentId?: string;
  playerId?: string;
  round?: number;
  totalRounds?: number;
  phase?: string;
  gameOver?: boolean;
  [key: string]: unknown;
}

const DECISION_PHASES = new Set(['communication', 'action']);
const TOOL = {
  getState: 'get_state',
  wait: 'wait_for_next_phase',
  endTurn: 'end_turn',
  submit: 'submit_action',
  readNotes: 'read_notes',
};

const FALLBACK_RULES =
  "Warden's Dilemma is an N-player iterated prisoner's dilemma. Each round has a payoff matrix, a communication phase " +
  'with private 1:1 messages, and an action phase where each player chooses C (cooperate), D (defect) or OPT_OUT.';

function defaultMcpUrl(): string {
  const port = process.env.PORT ?? '3000';
  return `http://localhost:${port}/warden_dilemma/mcp`;
}

/** Parse a tool result text into a state object, if it is (or contains) JSON with a phase. */
export function parseState(text: string): GameStateLike | null {
  let obj: unknown = null;
  try {
    obj = JSON.parse(text);
  } catch {
    const a = text.indexOf('{');
    const b = text.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        obj = JSON.parse(text.slice(a, b + 1));
      } catch {
        obj = null;
      }
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  if (!('phase' in o) && o.state && typeof o.state === 'object') return o.state as GameStateLike;
  return o as GameStateLike;
}

export function isOver(s: GameStateLike | null): boolean {
  if (!s) return false;
  const status = String((s as Record<string, unknown>).status ?? '').toLowerCase();
  return (
    s.phase === 'ended' ||
    s.gameOver === true ||
    (s as Record<string, unknown>).game_over === true ||
    status === 'ended' ||
    status === 'completed'
  );
}

export interface ChatMessageLike {
  from?: string;
  to?: string;
  text?: string;
  at?: string;
  round?: number;
}

const messageKey = (m: ChatMessageLike) => `${m.round ?? ''}|${m.from ?? ''}|${m.at ?? ''}|${m.text ?? ''}`;

/** Private messages addressed to the player in this state. */
export function incomingMessages(s: GameStateLike | null, me?: string): ChatMessageLike[] {
  if (!s || !Array.isArray(s.messages)) return [];
  const you = me ?? playerIdOf(s);
  return (s.messages as ChatMessageLike[]).filter((m) => m && typeof m === 'object' && (!you || m.to === you));
}

/** The note the model gets when messages arrive while the chat is still open. */
export function newMessagesNote(fresh: ChatMessageLike[], s: GameStateLike | null): string {
  const left = typeof s?.secondsLeft === 'number' ? ` (about ${s.secondsLeft} s left)` : '';
  const lines = fresh.map((m) => `- from ${m.from ?? '?'}: ${JSON.stringify(m.text ?? '')}`).join('\n');
  return (
    `New message${fresh.length > 1 ? 's' : ''} to you while the chat is still open${left}:\n${lines}\n` +
    'You can answer now with send_message (you do not need to call end_turn again), or stay silent. ' +
    'Then call wait_for_next_phase.'
  );
}

function phaseKey(s: GameStateLike | null): string {
  return s ? `${s.round ?? '?'}:${s.phase ?? '?'}` : '?';
}

/** Fields of a wait result that describe the wait, not the game. */
const WAIT_FIELDS = new Set(['changed', 'reason', 'newMessages']);

/** State without clock fields or wait metadata, to tell a real change (new chat, new phase) from a timeout. */
export function fingerprint(s: GameStateLike | null): string {
  if (!s) return '';
  return JSON.stringify(s, (k, v) =>
    WAIT_FIELDS.has(k) || /second|time|deadline|remaining|elapsed|now$/i.test(k) ? undefined : v,
  );
}

function playerIdOf(s: GameStateLike | null): string | undefined {
  if (!s) return undefined;
  const o = s as Record<string, unknown>;
  for (const k of ['playerId', 'you', 'yourId', 'your_player_id', 'player_id', 'me']) {
    if (typeof o[k] === 'string') return o[k] as string;
  }
  return undefined;
}

function experimentIdOf(s: GameStateLike | null): string | undefined {
  if (!s) return undefined;
  const o = s as Record<string, unknown>;
  for (const k of ['experimentId', 'experiment_id', 'gameId']) {
    if (typeof o[k] === 'string') return o[k] as string;
  }
  return undefined;
}

function phaseHint(phase: string | undefined): string {
  if (phase === 'communication') {
    return (
      'Communication phase: this is the only time this round you can talk to the other players. ' +
      'Use send_message (private, one recipient each) to negotiate, propose deals or ask about intentions, if that helps you. ' +
      'Call end_turn when you are done talking, then wait_for_next_phase. If someone writes to you before the chat closes, ' +
      'you are woken (even after end_turn) and can answer with send_message.'
    );
  }
  if (phase === 'action') {
    return 'Action phase: call submit_action with C, D or OPT_OUT. Use write_note first if you want to remember plans or promises. Then call wait_for_next_phase.';
  }
  return 'Act with the tools if needed, then call wait_for_next_phase.';
}

interface ToolOutcome {
  text: string;
  isError: boolean;
}

export async function runClaudePlayer(opts: ClaudePlayerOptions = {}): Promise<ClaudePlayerResult> {
  const model = resolveModel(opts.model);
  const log = opts.log ?? ((line: string) => process.stderr.write(line + '\n'));
  const maxSteps = opts.maxStepsPerPhase ?? 12;
  const stepsPerMessage = opts.stepsPerMessage ?? 4;
  const maxTokens = opts.maxTokens ?? 1024;
  const waitSeconds = Math.min(120, Math.max(1, opts.waitSeconds ?? 60));
  const deadline = Date.now() + (opts.maxMinutes ?? 60) * 60_000;
  const usage = emptyUsage();
  let modelCalls = 0;
  let toolCalls = 0;

  let createMessage = opts.createMessage;
  if (!createMessage) {
    loadEnvKeys(['ANTHROPIC_API_KEY']);
    const anthropic = new Anthropic({ apiKey: opts.apiKey ?? process.env.ANTHROPIC_API_KEY, maxRetries: 4 });
    createMessage = (params) => anthropic.messages.create(params);
  }

  let client = opts.client;
  const ownClient = !client;
  if (!client) {
    if (!opts.token) throw new Error('claude-player: an agent token is required (--token or WD_AGENT_TOKEN)');
    const url = new URL(opts.mcpUrl ?? defaultMcpUrl());
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${opts.token}` } },
    });
    client = new Client({ name: 'warden-claude-player', version: '0.1.0' });
    await client.connect(transport);
  }
  const mcp = client;

  const listed = await mcp.listTools();
  const toolNames = new Set(listed.tools.map((t) => t.name));
  const tools: Anthropic.Messages.Tool[] = listed.tools.map((t) => ({
    name: t.name,
    description: t.description ?? '',
    input_schema: (t.inputSchema ?? { type: 'object', properties: {} }) as Anthropic.Messages.Tool.InputSchema,
  }));
  const rules = mcp.getInstructions() ?? FALLBACK_RULES;

  let transcriptPath: string | null = null;
  const pending: string[] = [];
  const record = (type: string, fields: Record<string, unknown> = {}) => {
    const line = JSON.stringify({ t: new Date().toISOString(), type, ...fields });
    if (transcriptPath) appendFileSync(transcriptPath, line + '\n');
    else pending.push(line);
  };

  let lastState: GameStateLike | null = null;
  const callTool = async (name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome> => {
    toolCalls++;
    let out: ToolOutcome;
    try {
      const res = await mcp.callTool({ name, arguments: args }, undefined, {
        timeout: (waitSeconds + 30) * 1000,
      });
      const content = (res.content ?? []) as Array<{ type: string; text?: string }>;
      const text = content
        .filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('\n');
      out = { text, isError: res.isError === true };
    } catch (err) {
      out = { text: `Error: ${(err as Error).message}`, isError: true };
    }
    record('tool_result', { name, input: args, isError: out.isError, text: out.text });
    // Every tool may carry the current state ({ok, state} for actions); keep the freshest view.
    const s = parseState(out.text);
    if (s && typeof s.phase === 'string') lastState = s;
    return out;
  };

  let stateErrors = 0;
  const getState = async (): Promise<GameStateLike | null> => {
    const r = await callTool(TOOL.getState);
    const s = r.isError ? null : parseState(r.text);
    if (s) {
      lastState = s;
      stateErrors = 0;
    } else stateErrors++;
    return s;
  };

  /** Wait until the phase, round or visible state changes (or the game ends). Returns the last wait result. */
  const waitForChange = async (from: GameStateLike | null): Promise<ToolOutcome & { state: GameStateLike | null }> => {
    const fp = fingerprint(from);
    // The server's wait only reports changes after the call starts, so first check
    // whether something already changed since `from` was read (e.g. the phase moved on).
    const now = await callTool(TOOL.getState);
    const cur = now.isError ? null : parseState(now.text);
    if (cur) {
      lastState = cur;
      if (isOver(cur) || fingerprint(cur) !== fp) return { ...now, state: cur };
    }
    for (;;) {
      const r = await callTool(TOOL.wait, { timeout_seconds: waitSeconds });
      const s = r.isError ? null : parseState(r.text);
      if (s) {
        lastState = s;
        stateErrors = 0;
        if (isOver(s) || fingerprint(s) !== fp) return { ...r, state: s };
      } else {
        stateErrors++;
        if (stateErrors >= 3) return { ...r, state: null };
        await new Promise((res) => setTimeout(res, 1000));
      }
      if (Date.now() > deadline) return { ...r, state: s };
    }
  };

  const experimentFromOpts = opts.experimentId;
  let state = await getState();
  const experimentId = experimentFromOpts ?? experimentIdOf(state) ?? 'unknown-experiment';
  const playerId = opts.playerId ?? playerIdOf(state) ?? 'unknown-player';
  const tag = `[${playerId}]`;
  const logDir = resolve(opts.logDir ?? process.env.WD_LOG_DIR ?? './logs');
  transcriptPath = join(logDir, 'players', `${experimentId}-${playerId}.jsonl`);
  mkdirSync(dirname(transcriptPath), { recursive: true });
  for (const line of pending) appendFileSync(transcriptPath, line + '\n');
  pending.length = 0;
  record('start', { experimentId, playerId, model, tools: [...toolNames] });
  log(`${tag} playing with ${model} (${toolNames.size} tools)`);

  const system =
    `${rules}\n\nYou are player ${playerId}. You play the whole game through the tools. ` +
    'Your goal is the highest total score you can get for yourself. ' +
    'Be brief: act through tool calls, not long prose. At each phase you get a fresh view of the game and of your notes, ' +
    'so use write_note for anything you want to remember (promises, who kept their word, your plan). ' +
    'During the communication phase, a new message to you wakes you up even after end_turn; answer it with send_message if that helps you.';

  let consecutiveModelErrors = 0;

  /** Play one decision phase. Returns the state after the phase ends (or the game ends). */
  const playPhase = async (start: GameStateLike, startText: string): Promise<GameStateLike | null> => {
    const key0 = phaseKey(start);
    const phase = start.phase;
    let notes = '';
    if (toolNames.has(TOOL.readNotes)) {
      const n = await callTool(TOOL.readNotes);
      notes = n.isError ? '' : n.text;
    }
    const prompt =
      `Round ${start.round ?? '?'} of ${start.totalRounds ?? '?'}, phase: ${phase ?? '?'}.\n${phaseHint(phase)}\n\n` +
      `Current state:\n${startText}\n\nYour notes:\n${notes.trim() || '(none)'}`;
    const messages: MessageParam[] = [{ role: 'user', content: prompt }];
    record('phase_start', { round: start.round, phase, prompt });
    log(`${tag} round ${start.round} ${phase}`);

    let endedTurn = false;
    let submitted = false;
    let nudged = false;

    // Messages to this player that the model has been shown. Anything else that
    // shows up while the chat is open wakes the model instead of the wait going on.
    const shown = new Set(incomingMessages(start, playerId).map(messageKey));
    const unseen = (s: GameStateLike | null) => incomingMessages(s, playerId).filter((m) => !shown.has(messageKey(m)));
    const sameChat = (s: GameStateLike | null) => phase === 'communication' && !!s && !isOver(s) && phaseKey(s) === key0;

    /** Wait in this phase; returns early with `fresh` when a new message arrives during the chat. */
    const waitHere = async (): Promise<ToolOutcome & { state: GameStateLike | null; fresh: ChatMessageLike[] }> => {
      const cur = lastState as GameStateLike | null;
      if (sameChat(cur) && unseen(cur).length > 0) {
        return { text: JSON.stringify(cur), isError: false, state: cur, fresh: unseen(cur) };
      }
      const w = await waitForChange(cur);
      return { ...w, fresh: sameChat(w.state) ? unseen(w.state) : [] };
    };
    let budget = maxSteps;
    const onFresh = (fresh: ChatMessageLike[], step: number) => {
      for (const m of fresh) shown.add(messageKey(m));
      record('woken', { round: start.round, phase, messages: fresh });
      log(`${tag} round ${start.round} ${phase}: woken by ${fresh.length} new message(s)`);
      budget = Math.min(maxSteps * 3, Math.max(budget, step + 1 + stepsPerMessage));
    };

    const finishPhase = async (): Promise<GameStateLike | null> => {
      if (phase === 'communication' && !endedTurn && toolNames.has(TOOL.endTurn)) {
        record('auto', { action: 'end_turn' });
        await callTool(TOOL.endTurn);
        endedTurn = true;
      }
      let s: GameStateLike | null = lastState;
      while (s && !isOver(s) && phaseKey(s) === key0 && Date.now() < deadline) {
        s = (await waitForChange(s)).state;
      }
      return s;
    };

    for (let step = 0; step < budget; step++) {
      // What the model is about to see (tool results carry the state) counts as shown.
      for (const m of incomingMessages(lastState, playerId)) shown.add(messageKey(m));
      let resp: Message;
      try {
        resp = await createMessage!({ model, max_tokens: maxTokens, system, tools, messages });
        consecutiveModelErrors = 0;
      } catch (err) {
        consecutiveModelErrors++;
        record('model_error', { error: (err as Error).message });
        log(`${tag} model error: ${(err as Error).message}`);
        if (consecutiveModelErrors >= 3) throw err;
        return finishPhase();
      }
      modelCalls++;
      addUsage(usage, resp.usage as unknown as Partial<Record<keyof TokenUsage, number>>);
      record('model_response', { stop_reason: resp.stop_reason, content: resp.content, usage: resp.usage });
      messages.push({ role: 'assistant', content: resp.content });

      const uses = resp.content.filter((c): c is Anthropic.Messages.ToolUseBlock => c.type === 'tool_use');
      if (uses.length === 0) {
        if (phase === 'action' && !submitted && !nudged && toolNames.has(TOOL.submit)) {
          nudged = true;
          messages.push({ role: 'user', content: 'You have not submitted an action this round. Call submit_action now.' });
          continue;
        }
        if (phase === 'communication' && !endedTurn && toolNames.has(TOOL.endTurn)) {
          record('auto', { action: 'end_turn' });
          await callTool(TOOL.endTurn);
          endedTurn = true;
        }
        const w = await waitHere();
        if (!w.state || isOver(w.state) || phaseKey(w.state) !== key0) return w.state;
        if (w.fresh.length > 0) {
          onFresh(w.fresh, step);
          messages.push({ role: 'user', content: `${newMessagesNote(w.fresh, w.state)}\n\nCurrent state:\n${w.text}` });
        } else {
          messages.push({ role: 'user', content: `Update (same phase):\n${w.text}` });
        }
        continue;
      }

      const results: Anthropic.Messages.ToolResultBlockParam[] = [];
      let next: GameStateLike | null = null;
      for (const use of uses) {
        if (next) {
          results.push({ type: 'tool_result', tool_use_id: use.id, content: 'Skipped: the phase changed.', is_error: true });
          continue;
        }
        const input = (use.input ?? {}) as Record<string, unknown>;
        let out: ToolOutcome;
        if (use.name === TOOL.wait) {
          const w = await waitHere();
          out = w;
          if (!w.state || isOver(w.state) || phaseKey(w.state) !== key0) next = w.state ?? { phase: 'ended' };
          else if (w.fresh.length > 0) {
            onFresh(w.fresh, step);
            out = { text: `${newMessagesNote(w.fresh, w.state)}\n\n${w.text}`, isError: w.isError };
          }
        } else {
          out = await callTool(use.name, input);
          const s = lastState as GameStateLike | null;
          if (s && (isOver(s) || phaseKey(s) !== key0)) next = s;
          if (use.name === TOOL.endTurn && !out.isError) endedTurn = true;
          if (use.name === TOOL.submit && !out.isError) submitted = true;
        }
        results.push({ type: 'tool_result', tool_use_id: use.id, content: out.text || '(ok)', is_error: out.isError });
      }
      if (next) return next;
      messages.push({ role: 'user', content: results });
    }
    record('phase_cap', { round: start.round, phase, maxSteps });
    return finishPhase();
  };

  const handled = new Set<string>();
  let error: string | undefined;
  try {
    while (Date.now() < deadline) {
      if (!state) {
        if (stateErrors >= 3) throw new Error('could not read the game state');
        state = await getState();
        continue;
      }
      if (isOver(state)) break;
      const key = phaseKey(state);
      const decide = state.phase === undefined || DECISION_PHASES.has(state.phase);
      if (decide && !handled.has(key)) {
        handled.add(key);
        // Re-read the state so the prompt carries the freshest view.
        const fresh = await callTool(TOOL.getState);
        const s = fresh.isError ? null : parseState(fresh.text);
        if (s && phaseKey(s) === key && !isOver(s)) {
          lastState = s;
          state = await playPhase(s, fresh.text);
        } else {
          state = s ?? state;
        }
      } else {
        state = (await waitForChange(state)).state;
      }
    }
    if (state && !isOver(state)) error = 'stopped before the game ended (time limit)';
  } catch (err) {
    error = (err as Error).message;
    record('error', { error });
    log(`${tag} error: ${error}`);
  }

  const finalState = state && isOver(state) ? ((await getState()) ?? state) : lastState;
  const costUSD = estimateCostUSD(model, usage);
  record('end', { usage, costUSD, modelCalls, toolCalls, finalState, error });
  log(`${tag} done: ${modelCalls} model calls, ~$${costUSD.toFixed(4)}${error ? `, error: ${error}` : ''}`);
  if (ownClient) await mcp.close().catch(() => {});
  return { experimentId, playerId, model, finalState, usage, costUSD, modelCalls, toolCalls, transcriptPath, error };
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[a.slice(2)] = argv[++i];
    else out[a.slice(2)] = true;
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      'Usage: tsx src/claude-player.ts --token <agent token> [--url <mcp url>] [--model haiku|sonnet|<id>]\n' +
        '       [--log-dir ./logs] [--experiment <id>] [--player <id>] [--quiet]\n',
    );
    return;
  }
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined);
  const result = await runClaudePlayer({
    mcpUrl: str('url') ?? process.env.WD_MCP_URL,
    token: str('token') ?? process.env.WD_AGENT_TOKEN,
    model: str('model'),
    logDir: str('log-dir'),
    experimentId: str('experiment'),
    playerId: str('player'),
    log: args.quiet ? () => {} : undefined,
  });
  process.stdout.write(
    JSON.stringify({
      experimentId: result.experimentId,
      playerId: result.playerId,
      model: result.model,
      usage: result.usage,
      costUSD: result.costUSD,
      modelCalls: result.modelCalls,
      transcriptPath: result.transcriptPath,
      error: result.error,
    }) + '\n',
  );
  if (result.error) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`claude-player: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
