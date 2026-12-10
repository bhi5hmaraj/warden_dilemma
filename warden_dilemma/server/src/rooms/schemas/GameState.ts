/**
 * Colyseus State Schemas
 *
 * Defines the synchronized state structure for the GameRoom.
 * These schemas are automatically synchronized to all connected clients.
 */

import { Schema, type, filter, filterChildren, MapSchema, ArraySchema } from '@colyseus/schema';

/**
 * Who a client is, set on client.userData when it joins the GameRoom.
 * Filters below use it so a player only receives what that player may see.
 */
export interface ClientView {
  role: 'experimenter' | 'player';
  playerId?: string;
}

function viewOf(client: any): ClientView | undefined {
  return client?.userData as ClientView | undefined;
}

/**
 * Player state within a game
 *
 * Tracks individual player progress, connection status, and current action.
 */
export class PlayerState extends Schema {
  @type('string') id: string = '';
  @type('number') slot: number = 0;
  @type('string') type: string = 'human'; // 'human' | 'ai' | 'scripted'
  @type('string') name: string = '';

  // Connection status
  @type('boolean') isConnected: boolean = true;

  // Game progress
  @type('number') cumulativeScore: number = 0;
  @type('number') refusalsRemaining: number = 3;

  // Current round state
  // Hidden from other players until the revelation phase.
  @filter(function (this: PlayerState, client: any, _value: any, root: GameState) {
    const view = viewOf(client);
    if (!view) return false;
    if (view.role === 'experimenter' || view.playerId === this.id) return true;
    return root.phase === 'revelation' || root.phase === 'ended';
  })
  @type('string') currentAction?: string; // 'C' | 'D' | 'OPT_OUT' | undefined
  @type('boolean') actionSubmitted: boolean = false;

  constructor(
    id: string,
    slot: number,
    type: string,
    name: string,
    maxRefusals: number
  ) {
    super();
    this.id = id;
    this.slot = slot;
    this.type = type;
    this.name = name;
    this.refusalsRemaining = maxRefusals;
  }
}

/**
 * Chat message structure
 *
 * Represents a single message in the chat history.
 */
export class ChatMessageState extends Schema {
  @type('string') id: string = '';
  @type('string') fromPlayer: string = '';
  @type('string') toPlayer: string = '';
  @type('string') content: string = '';
  @type('number') timestamp: number = 0;
  @type('number') roundNumber: number = 0;

  constructor(
    id: string,
    fromPlayer: string,
    toPlayer: string,
    content: string,
    roundNumber: number
  ) {
    super();
    this.id = id;
    this.fromPlayer = fromPlayer;
    this.toPlayer = toPlayer;
    this.content = content;
    this.timestamp = Date.now();
    this.roundNumber = roundNumber;
  }
}

/**
 * Round history entry
 *
 * Stores the results of a completed round.
 */
export class RoundHistoryState extends Schema {
  @type('number') roundNumber: number = 0;
  @type('string') payoffMatrix: string = '{}'; // JSON string
  @type('string') actions: string = '{}'; // JSON string: Record<PlayerId, Action>
  @type('string') payoffs: string = '{}'; // JSON string: Record<PlayerId, number>
  @type('string') scores: string = '{}'; // JSON string: Record<PlayerId, number>
  @type('number') revealedAt: number = 0;

  constructor(
    roundNumber: number,
    payoffMatrix: string,
    actions: string,
    payoffs: string,
    scores: string
  ) {
    super();
    this.roundNumber = roundNumber;
    this.payoffMatrix = payoffMatrix;
    this.actions = actions;
    this.payoffs = payoffs;
    this.scores = scores;
    this.revealedAt = Date.now();
  }
}

/**
 * Main game state
 *
 * Root state object synchronized across all clients.
 * Contains all game progression, player states, and history.
 */
export class GameState extends Schema {
  // Experiment metadata
  @type('string') experimentId: string = '';
  @type('string') experimentName: string = '';

  // Game progression
  @type('number') currentRound: number = 0;
  @type('number') totalRounds: number = 0;
  @type('string') phase: string = 'waiting'; // 'waiting' | 'announcement' | 'communication' | 'action' | 'revelation'
  @type('number') phaseEndsAt: number = 0; // Unix timestamp (ms)

  // Current round data
  @type('string') currentPayoffMatrix: string = ''; // JSON string

  // Player states
  @type({ map: PlayerState }) players = new MapSchema<PlayerState>();

  // Chat history (entire game)
  // A player receives only the messages it sent or received; the experimenter receives all.
  @filterChildren(function (_client: any, _key: any, value: ChatMessageState) {
    const view = viewOf(_client);
    if (!view) return false;
    if (view.role === 'experimenter') return true;
    return value.fromPlayer === view.playerId || value.toPlayer === view.playerId;
  })
  @type([ChatMessageState]) chatHistory = new ArraySchema<ChatMessageState>();

  // Round history
  @type([RoundHistoryState]) roundHistory = new ArraySchema<RoundHistoryState>();

  // Metadata
  @type('number') startedAt: number = 0;
  @type('number') endedAt: number = 0;

  constructor(experimentId: string, experimentName: string, totalRounds: number) {
    super();
    this.experimentId = experimentId;
    this.experimentName = experimentName;
    this.totalRounds = totalRounds;
  }
}
