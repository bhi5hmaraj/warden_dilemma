/**
 * Agent registry
 *
 * In-memory bookkeeping for agent seats (players driven over MCP, not a
 * browser websocket):
 * - one random bearer token per `agent` seat, issued when the experiment is
 *   created and kept for the life of the server process;
 * - the live GameRoom of each experiment, so the agent API can reach it.
 */

import { randomBytes } from 'crypto';
import type { GameRoom } from '../rooms/GameRoom';
import type { ExperimentConfig, PlayerConfig, PlayerId } from '../types';

export interface AgentSeat {
  experimentId: string;
  playerId: PlayerId;
}

const seatsByToken = new Map<string, AgentSeat>();
const tokensByExperiment = new Map<string, Record<PlayerId, string>>();
// Tokens of server-side Claude players (ai seats with a Claude aiModel).
// Never returned to API clients.
const serverTokensByExperiment = new Map<string, Record<PlayerId, string>>();
const roomsByExperiment = new Map<string, GameRoom>();
// Rooms that were disposed (e.g. 10 s after game end). Kept so agents can
// still read the final state of their game.
const disposedRoomsByExperiment = new Map<string, GameRoom>();

export function playerIdForSlot(slot: number): PlayerId {
  return `player_${slot}`;
}

/**
 * The Claude model an `ai` seat should be played by, or undefined when the
 * seat is not an ai seat or its aiModel is not a Claude model.
 * Accepts full ids (claude-haiku-5-5) and the aliases haiku, sonnet, opus.
 */
export function claudeAiModel(player: PlayerConfig): string | undefined {
  if (player.type !== 'ai' || typeof player.aiModel !== 'string') return undefined;
  const model = player.aiModel.trim();
  return /^(claude|haiku$|sonnet$|opus$)/i.test(model) ? model : undefined;
}

/** True for seats played over MCP: `agent` seats and Claude-played `ai` seats. */
export function isMcpSeat(player: PlayerConfig): boolean {
  return player.type === 'agent' || claudeAiModel(player) !== undefined;
}

/**
 * Issue one token per `agent` seat of the experiment (and, kept server-side,
 * one per Claude-played `ai` seat; see getServerPlayerTokens).
 * Returns `{ player_k: token }` (empty when there are no agent seats).
 */
export function issueAgentTokens(
  experimentId: string,
  config: ExperimentConfig
): Record<PlayerId, string> {
  const tokens: Record<PlayerId, string> = {};
  const serverTokens: Record<PlayerId, string> = {};
  for (const player of config.players) {
    if (!isMcpSeat(player)) continue;
    const playerId = playerIdForSlot(player.slot);
    const token = randomBytes(24).toString('base64url');
    if (player.type === 'agent') tokens[playerId] = token;
    else serverTokens[playerId] = token;
    seatsByToken.set(token, { experimentId, playerId });
  }
  tokensByExperiment.set(experimentId, tokens);
  serverTokensByExperiment.set(experimentId, serverTokens);
  return tokens;
}

/** The seat a token belongs to, or undefined for an unknown token. */
export function resolveAgentToken(token: string): AgentSeat | undefined {
  return seatsByToken.get(token);
}

/** `{ player_k: token }` for an experiment (empty when none were issued). */
export function getAgentTokens(experimentId: string): Record<PlayerId, string> {
  return tokensByExperiment.get(experimentId) ?? {};
}

/** `{ player_k: token }` of the Claude-played ai seats (server use only). */
export function getServerPlayerTokens(experimentId: string): Record<PlayerId, string> {
  return serverTokensByExperiment.get(experimentId) ?? {};
}

/** Forget all tokens of an experiment (e.g. when it is deleted). */
export function revokeAgentTokens(experimentId: string): void {
  for (const map of [tokensByExperiment, serverTokensByExperiment]) {
    const tokens = map.get(experimentId);
    if (tokens) {
      for (const token of Object.values(tokens)) seatsByToken.delete(token);
    }
    map.delete(experimentId);
  }
}

/** Called by GameRoom.onCreate. */
export function registerGameRoom(experimentId: string, room: GameRoom): void {
  roomsByExperiment.set(experimentId, room);
}

/**
 * Called by GameRoom.onDispose. Only removes the entry if it is still this
 * room (a newer room for the same experiment is left alone).
 */
export function unregisterGameRoom(experimentId: string, room: GameRoom): void {
  if (roomsByExperiment.get(experimentId) === room) {
    roomsByExperiment.delete(experimentId);
    disposedRoomsByExperiment.set(experimentId, room);
  }
}

/** The live GameRoom of an experiment, if one exists. */
export function getGameRoom(experimentId: string): GameRoom | undefined {
  return roomsByExperiment.get(experimentId);
}

/**
 * The live GameRoom of an experiment or, once it was disposed, the last one
 * (its state is still in memory). Used to answer agents after the game ends.
 */
export function getLatestGameRoom(experimentId: string): GameRoom | undefined {
  return roomsByExperiment.get(experimentId) ?? disposedRoomsByExperiment.get(experimentId);
}

/** Test helper. */
export function resetAgentRegistry(): void {
  seatsByToken.clear();
  tokensByExperiment.clear();
  serverTokensByExperiment.clear();
  roomsByExperiment.clear();
  disposedRoomsByExperiment.clear();
}
