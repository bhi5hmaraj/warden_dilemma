/**
 * Headless game runner: create a game with N agent seats, start it with no
 * browser, play every seat with a Claude player over MCP, then write a
 * Markdown summary next to the game's JSONL event log.
 *
 *   pnpm --filter warden-dilemma-agents run-game --start-server --port 3101 \
 *     --players 4 --rounds 3 --models haiku
 *
 * Without --start-server it talks to a server already running at --url; that
 * server must write its event log under the same --log-dir (WD_LOG_DIR).
 */

import { spawn, type ChildProcess } from 'child_process';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { runClaudePlayer, type ClaudePlayerResult } from './claude-player.js';
import { loadEnvKeys } from './env.js';
import { resolveModel } from './models.js';
import { readGameLog, summarizeGame, type GameEvent, type SeatInfo } from './summary.js';

export interface RunGameOptions {
  /** Server base URL, e.g. http://localhost:3101. */
  baseUrl?: string;
  players?: number;
  rounds?: number;
  /** One model per seat (aliases ok). A shorter list repeats its last entry. */
  models?: string[];
  /** Base log dir: games/<id>.jsonl (server), players/<id>-<p>.jsonl, games/<id>.md. */
  logDir?: string;
  /** Hard deadlines in agent timing (the phase ends early once all seats are done). */
  communicationSeconds?: number;
  actionSeconds?: number;
  maxRefusals?: number;
  /** Payoff preset: static (default), random_walk, adaptive_anti_coop, escalating_stakes. */
  preset?: PayoffPresetName;
  /** Spawn the game server (tsx server/src/index.ts) on the port of baseUrl for this run. */
  startServer?: boolean;
  maxMinutes?: number;
  name?: string;
  /** Run a seat in place of the Claude player (tests). */
  playSeat?: (seat: { playerId: string; token: string; model: string; mcpUrl: string; logDir: string; experimentId: string }) => Promise<Partial<ClaudePlayerResult>>;
  log?: (line: string) => void;
}

export interface RunGameResult {
  experimentId: string;
  logPath: string;
  summaryPath: string;
  summary: string;
  seats: SeatInfo[];
  finalScores: Record<string, number> | null;
  costUSD: number;
  complete: boolean;
}

const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, '..', '..', 'server');

export type PayoffPresetName = 'static' | 'random_walk' | 'adaptive_anti_coop' | 'escalating_stakes';

export function gameConfig(o: { players: number; rounds: number; communicationSeconds: number; actionSeconds: number; maxRefusals: number; preset?: PayoffPresetName }) {
  return {
    numPlayers: o.players,
    numRounds: o.rounds,
    maxRefusals: o.maxRefusals,
    announcementDuration: 1000,
    communicationDuration: o.communicationSeconds * 1000,
    actionDuration: o.actionSeconds * 1000,
    revelationDuration: 1000,
    timing: 'agent' as const,
    payoffOrdering: { order: [] as string[] },
    payoffBounds: { min: -10, max: 10 },
    payoffGenerator: { type: 'preset' as const, preset: o.preset ?? 'static' },
    players: Array.from({ length: o.players }, (_, slot) => ({ slot, type: 'agent' as const })),
  };
}

async function postJson(url: string, body: unknown): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST ${url} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

async function serverAnswers(baseUrl: string): Promise<boolean> {
  try {
    await fetch(`${baseUrl}/warden_dilemma/api/experiments`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

async function waitForServer(baseUrl: string, ms: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + ms;
  let lastErr = '';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`game server exited with code ${child.exitCode}`);
    try {
      const res = await fetch(`${baseUrl}/warden_dilemma/api/experiments`);
      if (res.status < 500) return;
      lastErr = `status ${res.status}`;
    } catch (e) {
      lastErr = (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server at ${baseUrl} not ready after ${ms} ms (${lastErr})`);
}

function startServerProcess(port: string, logDir: string, log: (l: string) => void): ChildProcess {
  const tsx = join(serverDir, 'node_modules', '.bin', 'tsx');
  const dist = join(serverDir, 'dist', 'index.js');
  const useTsx = existsSync(tsx);
  const cmd = useTsx ? tsx : process.execPath;
  const args = useTsx ? ['src/index.ts'] : [dist];
  log(`starting game server on port ${port} (${useTsx ? 'tsx src/index.ts' : 'dist/index.js'}), WD_LOG_DIR=${logDir}`);
  const child = spawn(cmd, args, {
    cwd: serverDir,
    env: { ...process.env, PORT: port, WD_LOG_DIR: logDir, NODE_ENV: process.env.NODE_ENV ?? 'development' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr?.on('data', (d: Buffer) => {
    const s = d.toString();
    if (/error/i.test(s)) log(`[server] ${s.trim().slice(0, 300)}`);
  });
  return child;
}

async function waitForGameEnd(logPath: string, ms: number): Promise<GameEvent[]> {
  const deadline = Date.now() + ms;
  let events: GameEvent[] = [];
  while (true) {
    if (existsSync(logPath)) {
      events = readGameLog(logPath);
      if (events.some((e) => e.type === 'game_end')) return events;
    }
    if (Date.now() >= deadline) return events;
    await new Promise((r) => setTimeout(r, 250));
  }
}

export async function runGame(opts: RunGameOptions = {}): Promise<RunGameResult> {
  const log = opts.log ?? ((l: string) => process.stderr.write(`[run-game] ${l}\n`));
  const baseUrl = (opts.baseUrl ?? process.env.WD_URL ?? 'http://localhost:3101').replace(/\/+$/, '');
  const players = opts.players ?? 4;
  const rounds = opts.rounds ?? 5;
  const modelList = (opts.models?.length ? opts.models : ['haiku']).map(resolveModel);
  const logDir = resolve(opts.logDir ?? process.env.WD_LOG_DIR ?? './logs');
  const maxMinutes = opts.maxMinutes ?? 30;
  mkdirSync(join(logDir, 'games'), { recursive: true });

  let server: ChildProcess | null = null;
  try {
    if (opts.startServer) {
      const port = new URL(baseUrl).port || '3101';
      if (await serverAnswers(baseUrl)) throw new Error(`port ${port} is already in use; pick a free --port`);
      server = startServerProcess(port, logDir, log);
      await waitForServer(baseUrl, 60_000, server);
    }

    const config = gameConfig({
      players,
      rounds,
      communicationSeconds: opts.communicationSeconds ?? 120,
      actionSeconds: opts.actionSeconds ?? 60,
      maxRefusals: opts.maxRefusals ?? 2,
      preset: opts.preset,
    });
    const created = await postJson(`${baseUrl}/warden_dilemma/api/experiments`, {
      name: opts.name ?? `run-game ${new Date().toISOString()}`,
      config,
    });
    const experimentId: string = created.experimentId;
    const tokens: Record<string, string> = created.agentTokens ?? {};
    const seatIds = Object.keys(tokens).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (seatIds.length !== players) throw new Error(`expected ${players} agent tokens, got ${seatIds.length}`);
    const logPath = join(logDir, 'games', `${experimentId}.jsonl`);
    log(`experiment ${experimentId}: ${players} seats, ${rounds} rounds, models ${seatIds.map((_, i) => modelList[Math.min(i, modelList.length - 1)]).join(',')}`);

    await postJson(`${baseUrl}/warden_dilemma/api/experiments/${experimentId}/start`, {});
    log('game started');

    const mcpUrl = `${baseUrl}/warden_dilemma/mcp`;
    const play =
      opts.playSeat ??
      ((s) =>
        runClaudePlayer({
          mcpUrl: s.mcpUrl,
          token: s.token,
          model: s.model,
          logDir: s.logDir,
          experimentId: s.experimentId,
          playerId: s.playerId,
          maxMinutes,
          log: (l) => log(`${s.playerId}: ${l}`),
        }));
    const seats: SeatInfo[] = await Promise.all(
      seatIds.map(async (playerId, i) => {
        const model = modelList[Math.min(i, modelList.length - 1)];
        try {
          const r = await play({ playerId, token: tokens[playerId], model, mcpUrl, logDir, experimentId });
          return { playerId, model: r.model ?? model, costUSD: r.costUSD, modelCalls: r.modelCalls, error: r.error };
        } catch (e) {
          return { playerId, model, error: (e as Error).message };
        }
      }),
    );

    // Players return when they see the game end; give the server a moment to flush game_end.
    const events = await waitForGameEnd(logPath, 15_000);
    if (!events.length) log(`no event log at ${logPath}; is the server writing to the same WD_LOG_DIR?`);
    const end = events.find((e) => e.type === 'game_end');
    const summary = summarizeGame(events, { experimentId, seats, logPath });
    const summaryPath = join(logDir, 'games', `${experimentId}.md`);
    writeFileSync(summaryPath, summary + '\n');
    const costUSD = seats.reduce((a, s) => a + (s.costUSD ?? 0), 0);
    return {
      experimentId,
      logPath,
      summaryPath,
      summary,
      seats,
      finalScores: (end?.scores as Record<string, number>) ?? null,
      costUSD,
      complete: !!end,
    };
  } finally {
    if (server) {
      server.kill('SIGTERM');
      log('game server stopped');
    }
  }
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
      'Usage: tsx src/run-game.ts [--url http://localhost:3101 | --start-server --port 3101]\n' +
        '       [--players 4] [--rounds 5] [--models haiku,haiku,sonnet,haiku] [--log-dir ./logs]\n' +
        '       [--comm-seconds 120] [--action-seconds 60] [--max-refusals 2] [--max-minutes 30]\n' +
        '       [--preset static|random_walk|adaptive_anti_coop|escalating_stakes]\n',
    );
    return;
  }
  const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined);
  const num = (k: string) => (str(k) !== undefined ? Number(str(k)) : undefined);
  loadEnvKeys();
  const port = str('port');
  const result = await runGame({
    baseUrl: str('url') ?? (port ? `http://localhost:${port}` : undefined),
    startServer: !!args['start-server'],
    players: num('players'),
    rounds: num('rounds'),
    models: str('models')?.split(',').map((s) => s.trim()).filter(Boolean),
    logDir: str('log-dir'),
    communicationSeconds: num('comm-seconds'),
    actionSeconds: num('action-seconds'),
    maxRefusals: num('max-refusals'),
    maxMinutes: num('max-minutes'),
    preset: str('preset') as PayoffPresetName | undefined,
  });
  process.stdout.write(result.summary + '\n\n');
  process.stdout.write(`Event log: ${result.logPath}\nSummary:   ${result.summaryPath}\n`);
  if (!result.complete || result.seats.some((s) => s.error)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`run-game: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
