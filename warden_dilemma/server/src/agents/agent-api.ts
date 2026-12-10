/**
 * Agent API
 *
 * The in-process API that the MCP layer calls for agent seats. Every call is
 * keyed by the seat's bearer token (see agent-registry.ts), which picks the
 * experiment and the player.
 *
 * - getState(token)               -> AgentGameState (plain JSON)
 * - sendMessage(token, to, text)  -> AgentActionResult
 * - endTurn(token)                -> AgentActionResult
 * - submitAction(token, action)   -> AgentActionResult
 * - waitForChange(token, ms)      -> { changed, reason, newMessages, state }
 * - writeNote(token, text)        -> AgentActionResult
 * - readNotes(token)              -> AgentNote[]
 *
 * All functions are async. An unknown token throws AgentApiError; a rule
 * violation (wrong phase, bad recipient...) returns { ok: false, error }.
 */

import type { GameRoom, GameActionResult } from '../rooms/GameRoom';
import type { ExperimentConfig, PayoffMatrix, PlayerAction, PlayerId } from '../types';
import { getExperiment } from '../services/storage.service';
import { getLatestGameRoom, resolveAgentToken, type AgentSeat } from './agent-registry';

// ============================================================================
// Types
// ============================================================================

export type AgentPhase =
  | 'waiting'
  | 'announcement'
  | 'communication'
  | 'action'
  | 'revelation'
  | 'ended';

export interface AgentChatMessage {
  round: number;
  from: PlayerId;
  to: PlayerId;
  text: string;
  at: string; // ISO time
}

export interface AgentPastRound {
  round: number;
  actions: Record<PlayerId, PlayerAction>;
  payoffs: Record<PlayerId, number>;
  scores: Record<PlayerId, number>;
}

export interface AgentGameState {
  experimentId: string;
  you: PlayerId;
  playerId: PlayerId; // same as `you`
  otherPlayers: PlayerId[];
  round: number; // 0 before round 1
  totalRounds: number;
  phase: AgentPhase;
  gameOver: boolean;
  secondsLeft: number; // seconds left in the current phase (0 when none)
  payoffMatrix: { cooperate: number[]; defect: number[]; optOut: number } | null;
  payoffRule: string;
  yourScore: number;
  scores: Record<PlayerId, number>;
  refusalsLeft: number;
  endedTurn: boolean; // you called end_turn this round
  actionSubmitted: boolean; // you have an action in for this round
  yourAction: PlayerAction | null;
  pastRounds: AgentPastRound[];
  messages: AgentChatMessage[]; // every private message to or from you
  next: string; // one line: what you can do now
}

export type AgentActionResult =
  | { ok: true; state: AgentGameState }
  | { ok: false; error: string; state?: AgentGameState };

export interface AgentNote {
  round: number;
  text: string;
  at: string;
}

/**
 * Why a wait returned: the round or phase moved on, a new private message
 * reached this seat (same phase), the game ended, or the timeout passed.
 */
export type WaitReason = 'phase' | 'message' | 'game_over' | 'timeout';

export interface WaitResult {
  changed: boolean;
  reason: WaitReason;
  /** Messages to this seat it had not been shown before this wait returned. */
  newMessages: AgentChatMessage[];
  state: AgentGameState;
}

export class AgentApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentApiError';
  }
}

type AgentRoom = GameRoom;

export const PAYOFF_RULE =
  'k = how many OTHER players choose C this round (players who opt out do not count). ' +
  'If you play C you get cooperate[k]; if you play D you get defect[k]; ' +
  'OPT_OUT gives optOut no matter what others do and uses one refusal. ' +
  'Not acting in time counts as OPT_OUT without using a refusal.';

const MAX_WAIT_MS = 120_000;
const POLL_MS = 250;
// While a seat is in the communication phase and has not called end_turn, a
// wait is cut short so the agent gets to decide again (the phase only ends
// early once every agent seat has ended its turn).
const COMM_WAIT_CAP_MS = 15_000;

// Private notes, per token (kept for the life of the server process).
const notesByToken = new Map<string, AgentNote[]>();

// ============================================================================
// Helpers
// ============================================================================

function seatFor(token: string): AgentSeat {
  const seat = typeof token === 'string' ? resolveAgentToken(token) : undefined;
  if (!seat) throw new AgentApiError('Unknown or revoked agent token');
  return seat;
}

function roomFor(seat: AgentSeat): AgentRoom | undefined {
  return getLatestGameRoom(seat.experimentId) as AgentRoom | undefined;
}

function parseJson<T>(text: string, fallback: T): T {
  try {
    return text ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
}

function nextHint(state: Omit<AgentGameState, 'next'>): string {
  switch (state.phase) {
    case 'waiting':
      return 'The game has not started yet. Wait for the next phase.';
    case 'announcement':
      return 'Read the payoff matrix. Chat opens next; wait for the next phase.';
    case 'communication':
      return state.endedTurn
        ? 'You ended your turn. You can still answer new messages with send_message until the chat closes (no need to call end_turn again); otherwise wait for the action phase. wait_for_next_phase also returns when someone messages you.'
        : 'Send private messages if you want, then call end_turn. The action phase starts only after every agent has called end_turn (or at the deadline).';
    case 'action':
      return state.actionSubmitted
        ? 'Action submitted. Wait for the results.'
        : 'Submit your action now: C, D or OPT_OUT.';
    case 'revelation':
      return 'Results of this round are in. Wait for the next round.';
    case 'ended':
      return 'The game is over. Nothing left to do.';
  }
}

async function waitingState(seat: AgentSeat): Promise<AgentGameState> {
  const experiment = await getExperiment(seat.experimentId);
  const config = experiment?.config as ExperimentConfig | undefined;
  const players = (config?.players ?? []).map((p) => `player_${p.slot}`);
  const base = {
    experimentId: seat.experimentId,
    you: seat.playerId,
    playerId: seat.playerId,
    otherPlayers: players.filter((p) => p !== seat.playerId),
    round: 0,
    totalRounds: config?.numRounds ?? 0,
    phase: 'waiting' as AgentPhase,
    gameOver: false,
    secondsLeft: 0,
    payoffMatrix: null,
    payoffRule: PAYOFF_RULE,
    yourScore: 0,
    scores: Object.fromEntries(players.map((p) => [p, 0])),
    refusalsLeft: config?.maxRefusals ?? 0,
    endedTurn: false,
    actionSubmitted: false,
    yourAction: null,
    pastRounds: [],
    messages: [],
  };
  return { ...base, next: nextHint(base) };
}

/** Build the state one seat sees from a GameRoom. */
export function buildAgentState(room: AgentRoom, playerId: PlayerId): AgentGameState {
  const s = room.state;
  const me = s.players.get(playerId);
  const ended = s.phase === 'ended';
  const phase = (s.phase || 'waiting') as AgentPhase;

  const scores: Record<PlayerId, number> = {};
  const others: PlayerId[] = [];
  s.players.forEach((p, id) => {
    scores[id] = p.cumulativeScore;
    if (id !== playerId) others.push(id);
  });
  others.sort();

  const matrix: PayoffMatrix | undefined =
    room.getCurrentMatrix() ?? parseJson<PayoffMatrix | undefined>(s.currentPayoffMatrix, undefined);

  const pastRounds: AgentPastRound[] = s.roundHistory.map((r) => ({
    round: r.roundNumber,
    actions: parseJson(r.actions, {}),
    payoffs: parseJson(r.payoffs, {}),
    scores: parseJson(r.scores, {}),
  }));

  const messages: AgentChatMessage[] = s.chatHistory
    .filter((m) => m.fromPlayer === playerId || m.toPlayer === playerId)
    .map((m) => ({
      round: m.roundNumber,
      from: m.fromPlayer,
      to: m.toPlayer,
      text: m.content,
      at: new Date(m.timestamp).toISOString(),
    }));

  const secondsLeft =
    !ended && s.phaseEndsAt > 0 ? Math.max(0, Math.round((s.phaseEndsAt - Date.now()) / 1000)) : 0;

  const base: Omit<AgentGameState, 'next'> = {
    experimentId: room.experimentId,
    you: playerId,
    playerId,
    otherPlayers: others,
    round: s.currentRound,
    totalRounds: s.totalRounds,
    phase,
    gameOver: ended,
    secondsLeft,
    payoffMatrix: matrix
      ? { cooperate: matrix.cooperate, defect: matrix.defect, optOut: matrix.optOut }
      : null,
    payoffRule: PAYOFF_RULE,
    yourScore: me?.cumulativeScore ?? 0,
    scores,
    refusalsLeft: me?.refusalsRemaining ?? 0,
    endedTurn: room.hasEndedTurn(playerId),
    actionSubmitted: !!me?.actionSubmitted,
    yourAction: (me?.currentAction as PlayerAction | undefined) ?? null,
    pastRounds,
    messages,
  };
  return { ...base, next: nextHint(base) };
}

async function stateFor(seat: AgentSeat): Promise<AgentGameState> {
  const room = roomFor(seat);
  return seen(seat, room ? buildAgentState(room, seat.playerId) : await waitingState(seat));
}

/**
 * What each seat was last shown. waitForChange compares against it, so a
 * phase that changed between the agent's last call and its wait (e.g.
 * communication -> action right after end_turn) returns at once instead of
 * being skipped while the wait blocks for the next change, and a message
 * that arrived in between is reported as new.
 */
interface Seen {
  round: number;
  phase: AgentPhase;
  incoming: number; // messages to this seat
}
const lastSeen = new Map<string, Seen>();
const seatKey = (seat: AgentSeat) => `${seat.experimentId}|${seat.playerId}`;
function seen(seat: AgentSeat, state: AgentGameState): AgentGameState {
  lastSeen.set(seatKey(seat), view(state));
  return state;
}

function incomingOf(state: AgentGameState): AgentChatMessage[] {
  return state.messages.filter((m) => m.to === state.you);
}

function view(state: AgentGameState): Seen {
  return { round: state.round, phase: state.phase, incoming: incomingOf(state).length };
}

/** Why `state` differs from `from`, or null when it does not. */
function changeReason(from: Seen, state: AgentGameState): WaitReason | null {
  if (state.gameOver) return 'game_over';
  if (state.round !== from.round || state.phase !== from.phase) return 'phase';
  if (incomingOf(state).length > from.incoming) return 'message';
  return null;
}

// ============================================================================
// API
// ============================================================================

/** The game as this seat sees it. */
export async function getState(token: string): Promise<AgentGameState> {
  return stateFor(seatFor(token));
}

/** Private 1:1 message; only in the communication phase. */
export async function sendMessage(token: string, to: string, text: string): Promise<AgentActionResult> {
  const seat = seatFor(token);
  const room = roomFor(seat);
  if (!room) return { ok: false, error: 'The game has not started yet' };
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, error: 'Empty message' };
  const result = await room.sendChatFrom(seat.playerId, to, text);
  const state = seen(seat, buildAgentState(room, seat.playerId));
  return result.ok ? { ok: true, state } : { ok: false, error: result.error, state };
}

/** "I'm done talking this round." Only in the communication phase. */
export async function endTurn(token: string): Promise<AgentActionResult> {
  const seat = seatFor(token);
  const room = roomFor(seat);
  if (!room) return { ok: false, error: 'The game has not started yet' };
  if (room.state.phase !== 'communication') {
    return { ok: false, error: 'Not in communication phase', state: seen(seat, buildAgentState(room, seat.playerId)) };
  }
  const result: GameActionResult = room.endTurnFor(seat.playerId);
  const state = seen(seat, buildAgentState(room, seat.playerId));
  return result.ok ? { ok: true, state } : { ok: false, error: result.error, state };
}

/** C, D or OPT_OUT; only in the action phase, once per round. */
export async function submitAction(token: string, action: PlayerAction): Promise<AgentActionResult> {
  const seat = seatFor(token);
  const room = roomFor(seat);
  if (!room) return { ok: false, error: 'The game has not started yet' };
  const result = room.submitActionFor(seat.playerId, action);
  const state = seen(seat, buildAgentState(room, seat.playerId));
  return result.ok ? { ok: true, state } : { ok: false, error: result.error, state };
}

/**
 * Block until the phase or round changes, or a new message reaches this seat,
 * or the timeout passes (capped at 120 s). Returns at once if the game is over,
 * or if something changed since the seat last saw the state.
 *
 * A new message wakes the wait in every phase, including the communication
 * phase after end_turn: the agent can then answer with send_message while the
 * chat is still open. Answering does not undo end_turn, so in agent timing the
 * phase still ends once every agent seat has ended its turn.
 */
export async function waitForChange(token: string, timeoutMs: number): Promise<WaitResult> {
  const seat = seatFor(token);
  let limit = Math.max(0, Math.min(Number.isFinite(timeoutMs) ? timeoutMs : MAX_WAIT_MS, MAX_WAIT_MS));

  const shown = lastSeen.get(seatKey(seat));
  const initial = await stateFor(seat);
  const from: Seen = shown ?? view(initial);
  const result = (changed: boolean, reason: WaitReason, state: AgentGameState): WaitResult => ({
    changed,
    reason,
    newMessages: incomingOf(state).slice(from.incoming),
    state,
  });
  if (initial.gameOver) return result(false, 'game_over', initial);
  const early = changeReason(from, initial);
  if (early) return result(true, early, initial);
  if (initial.phase === 'communication' && !initial.endedTurn) limit = Math.min(limit, COMM_WAIT_CAP_MS);
  const deadline = Date.now() + limit;

  // Wake early on game events when the room emits them; poll as a fallback.
  let wake: (() => void) | undefined;
  let subscribed: AgentRoom | undefined;
  const onEvent = () => wake?.();
  const subscribe = () => {
    const room = roomFor(seat);
    if (room && room !== subscribed) {
      subscribed?.gameEvents.off('event', onEvent);
      room.gameEvents.on('event', onEvent);
      subscribed = room;
    }
  };

  try {
    while (true) {
      subscribe();
      const state = await stateFor(seat);
      const reason = changeReason(from, state);
      if (reason) return result(true, reason, state);
      const left = deadline - Date.now();
      if (left <= 0) return result(false, 'timeout', state);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.min(POLL_MS, left));
        function done() {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        }
        wake = done;
      });
    }
  } finally {
    subscribed?.gameEvents.off('event', onEvent);
  }
}

/** Save a private note (only this seat can read it; logged as a `note` event). */
export async function writeNote(token: string, text: string): Promise<AgentActionResult> {
  const seat = seatFor(token);
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, error: 'Empty note' };
  const room = roomFor(seat);
  const round = room?.state.currentRound ?? 0;
  const note: AgentNote = { round, text, at: new Date().toISOString() };
  const notes = notesByToken.get(token) ?? [];
  notes.push(note);
  notesByToken.set(token, notes);
  room?.logGameEvent('note', { round, player: seat.playerId, text });
  return { ok: true, state: await stateFor(seat) };
}

/** This seat's private notes, oldest first. */
export async function readNotes(token: string): Promise<AgentNote[]> {
  seatFor(token);
  return [...(notesByToken.get(token) ?? [])];
}

/** Test helper. */
export function resetAgentNotes(): void {
  notesByToken.clear();
  lastSeen.clear();
}
