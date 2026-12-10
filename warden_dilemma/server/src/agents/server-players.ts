/**
 * Server-side Claude players
 *
 * An `ai` seat whose `aiModel` is a Claude model (e.g. "claude-haiku-5-5" or
 * "haiku") is played by the same Claude player that external agents use
 * (`warden_dilemma/agents/src/claude-player.ts`), against this server's own
 * MCP endpoint, so people in the browser can play against Claude.
 *
 * The player runs as a child process of the server (the agents package is
 * ESM TypeScript run by tsx; the server is CommonJS), one per seat, started
 * when the game starts and stopped when the room is disposed. Its token goes
 * through the environment, not the command line.
 *
 * Needs ANTHROPIC_API_KEY (environment or ~/.env, read by the player) and the
 * agents package with its dependencies installed. When the player cannot be
 * started, the seat behaves like any other ai seat (auto opt-out).
 */

import { ChildProcess, spawn } from 'child_process';
import { existsSync } from 'fs';
import path from 'path';
import { logger } from '../services/logger.service';
import type { ExperimentConfig } from '../types';
import { claudeAiModel, getServerPlayerTokens, playerIdForSlot } from './agent-registry';

export interface ServerPlayerLaunch {
  playerId: string;
  model: string;
  process: ChildProcess;
}

/** warden_dilemma/agents, from server/src/agents or server/dist/agents. */
export function agentsPackageDir(): string {
  return process.env.WD_AGENTS_DIR || path.resolve(__dirname, '../../../agents');
}

function findPlayerCommand(): { command: string; args: string[] } | undefined {
  const dir = agentsPackageDir();
  const script = path.join(dir, 'src', 'claude-player.ts');
  if (!existsSync(script)) return undefined;
  const candidates = [
    path.join(dir, 'node_modules', '.bin', 'tsx'),
    path.resolve(__dirname, '../../node_modules/.bin/tsx'),
    path.resolve(dir, '../node_modules/.bin/tsx'),
  ];
  const tsx = candidates.find((c) => existsSync(c));
  return tsx ? { command: tsx, args: [script] } : undefined;
}

/** The MCP URL this server answers on (players connect over loopback). */
export function ownMcpUrl(): string {
  if (process.env.WD_SELF_MCP_URL) return process.env.WD_SELF_MCP_URL;
  const port = Number(process.env.PORT) || 3000;
  return `http://127.0.0.1:${port}/warden_dilemma/mcp`;
}

/**
 * Start one Claude player per Claude-played ai seat of the experiment.
 * Returns the launched players (empty when there are none or they cannot run).
 */
export function launchServerPlayers(
  experimentId: string,
  config: ExperimentConfig
): ServerPlayerLaunch[] {
  const seats = config.players
    .map((p) => ({ playerId: playerIdForSlot(p.slot), model: claudeAiModel(p) }))
    .filter((s): s is { playerId: string; model: string } => s.model !== undefined);
  if (seats.length === 0) return [];

  const tokens = getServerPlayerTokens(experimentId);
  const cmd = findPlayerCommand();
  if (!cmd) {
    logger.warn('Claude ai seats configured but the agents package is not installed; seats will opt out', {
      experimentId,
      agentsDir: agentsPackageDir(),
    } as any);
    return [];
  }

  const launches: ServerPlayerLaunch[] = [];
  for (const seat of seats) {
    const token = tokens[seat.playerId];
    if (!token) {
      logger.warn('No server token for Claude ai seat', { experimentId, playerId: seat.playerId } as any);
      continue;
    }
    const child = spawn(
      cmd.command,
      [
        ...cmd.args,
        '--url', ownMcpUrl(),
        '--model', seat.model,
        '--log-dir', path.resolve(process.env.WD_LOG_DIR || './logs'),
        '--experiment', experimentId,
        '--player', seat.playerId,
      ],
      {
        cwd: agentsPackageDir(),
        env: { ...process.env, WD_AGENT_TOKEN: token },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    const tag = `[claude ${seat.playerId}]`;
    child.stdout?.on('data', (d: Buffer) => logger.info(`${tag} ${d.toString().trim()}`));
    child.stderr?.on('data', (d: Buffer) => logger.debug(`${tag} ${d.toString().trim()}`));
    child.on('exit', (code) =>
      logger.info('Server-side Claude player exited', { experimentId, playerId: seat.playerId, code } as any)
    );
    child.on('error', (error) =>
      logger.error('Server-side Claude player failed to start', error, { experimentId, playerId: seat.playerId })
    );
    logger.info('Server-side Claude player started', {
      experimentId,
      playerId: seat.playerId,
      model: seat.model,
    } as any);
    launches.push({ playerId: seat.playerId, model: seat.model, process: child });
  }
  return launches;
}

/** Stop players that are still running (called when the room is disposed). */
export function stopServerPlayers(launches: ServerPlayerLaunch[]): void {
  for (const launch of launches) {
    if (launch.process.exitCode === null && !launch.process.killed) {
      launch.process.kill('SIGTERM');
    }
  }
}
