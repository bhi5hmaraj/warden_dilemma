/**
 * Game Room
 *
 * Main game orchestration room. Manages:
 * - 4-phase round progression (announcement, communication, action, revelation)
 * - Player state synchronization
 * - Chat message routing
 * - Payoff calculation
 * - Database persistence
 *
 * Game Flow:
 * 1. onCreate: Initialize from experiment config
 * 2. onJoin: Connect players to their assigned slots
 * 3. Round loop:
 *    a. Announcement phase: Generate + broadcast payoff matrix
 *    b. Communication phase: Route private 1:1 messages
 *    c. Action phase: Collect player actions (C/D/OPT_OUT)
 *    d. Revelation phase: Calculate payoffs, update scores, reveal results
 * 4. Game end: Save final state, show results
 */

import { Room, Client } from 'colyseus';
import { GameState, PlayerState, ChatMessageState, RoundHistoryState } from './schemas/GameState';
import { logger } from '../services/logger.service';
import { getExperiment, saveExperiment, saveGameResult } from '../services/redis.service';
import { PayoffEngine } from '../services/payoff-engine.service';
import {
  ExperimentConfig,
  PayoffMatrix,
  PlayerAction,
  RoundHistory,
} from '../types';
import { v4 as uuid } from 'uuid';
import { EventEmitter } from 'events';
import { isMcpSeat, registerGameRoom, unregisterGameRoom } from '../agents/agent-registry';
import { getPromiseCheck } from '../services/promises.service';
import { STRATEGY_INFO, isScriptedStrategy, scriptedMove, type PastRound } from '../services/strategies.service';
import { launchServerPlayers, stopServerPlayers, ServerPlayerLaunch } from '../agents/server-players';
import { GameEvent, GameEventLog } from '../agents/game-log';

export type GameActionResult = { ok: true } | { ok: false; error: string };

interface GameRoomOptions {
  experimentId: string;
  tokens?: Record<string, { role: 'experimenter' | 'player'; playerId?: string }>;
  // Start round 1 right away with no experimenter browser (agent-only games).
  headless?: boolean;
}

interface JoinOptions {
  role: 'experimenter' | 'player';
  playerId?: string;
}

export class GameRoom extends Room<GameState> {
  public experimentId!: string;
  private config!: ExperimentConfig;
  private payoffEngine!: PayoffEngine;
  private allowedTokens: Map<string, { role: 'experimenter' | 'player'; playerId?: string; name?: string }> = new Map();

  // Session tracking
  private experimenterSessionId?: string;
  private playerSessions: Map<string, string> = new Map(); // playerId -> sessionId
  private sessionToPlayerId: Map<string, string> = new Map(); // sessionId -> playerId

  // Current round payoff matrix (cached)
  private currentMatrix?: PayoffMatrix;

  // Phase management
  private phaseTimer?: NodeJS.Timeout;
  private isProcessingPhase: boolean = false;
  private started: boolean = false;
  private serverPlayers: ServerPlayerLaunch[] = [];

  // Agent seats: round in which each player last called end_turn
  private endedTurnRound: Map<string, number> = new Map();

  // JSONL event log + in-process event stream (agent API subscribes to 'event')
  private eventLog!: GameEventLog;
  public readonly gameEvents: EventEmitter = new EventEmitter();

  /**
   * Room creation
   */
  async onCreate(options: GameRoomOptions) {
    this.experimentId = options.experimentId;

    logger.info('GameRoom created', {
      roomId: this.roomId,
      experimentId: this.experimentId,
    });

    // Load configuration
    await this.loadExperimentConfig();

    // Let the agent API find this room
    registerGameRoom(this.experimentId, this);
    this.eventLog = new GameEventLog(this.experimentId);
    this.gameEvents.setMaxListeners(0);

    // Initialize payoff engine
    this.payoffEngine = new PayoffEngine(this.config);
    // ingest allowed tokens for auth
    if (options.tokens) {
      for (const [token, meta] of Object.entries(options.tokens)) {
        this.allowedTokens.set(token, meta);
      }
    }

    // Initialize game state
    const experiment = await getExperiment(this.experimentId);

    this.setState(
      new GameState(
        this.experimentId,
        experiment?.name || 'Unknown',
        this.config.numRounds
      )
    );

    // Initialize players
    this.initializePlayers();

    // Register message handlers
    this.onMessage('submit_action', this.handleSubmitAction.bind(this));
    this.onMessage('send_chat', this.handleSendChat.bind(this));
    this.onMessage('experimenter_start', this.handleExperimenterStart.bind(this));

    // Set max clients
    this.maxClients = this.config.numPlayers + 5; // Players + experimenter + buffer

    // Create game session record
    await this.createGameSession();

    logger.info('GameRoom initialized', {
      roomId: this.roomId,
      totalRounds: this.config.numRounds,
      numPlayers: this.config.numPlayers,
      headless: !!options.headless,
    });

    if (options.headless) {
      // No websocket client may ever join, so keep the room alive until the
      // game ends (endGame() disconnects it).
      this.autoDispose = false;
      setTimeout(() => {
        this.startGame().catch((error) =>
          logger.error('Headless start failed', error as Error, { roomId: this.roomId })
        );
      }, 0);
    }
  }

  /** Experiment config of this game. */
  public getConfig(): ExperimentConfig {
    return this.config;
  }

  /** True when this game uses agent timing (phases end once agents are done). */
  public isAgentTiming(): boolean {
    return this.config.timing === 'agent';
  }

  /**
   * Write one event to the JSONL log and emit it on `gameEvents`.
   */
  public logGameEvent(type: string, fields: Record<string, unknown> = {}): GameEvent {
    const event = this.eventLog.write(type, fields);
    this.gameEvents.emit('event', event);
    return event;
  }

  /**
   * An agent says it is done talking this round. Only in the communication
   * phase; calling it twice in a round is harmless.
   */
  public endTurnFor(playerId: string): GameActionResult {
    if (!this.state.players.get(playerId)) {
      return { ok: false, error: 'Unknown player' };
    }
    if (this.state.phase !== 'communication') {
      return { ok: false, error: 'Not in communication phase' };
    }
    if (this.endedTurnRound.get(playerId) === this.state.currentRound) {
      return { ok: true };
    }
    this.endedTurnRound.set(playerId, this.state.currentRound);
    this.logGameEvent('end_turn', { round: this.state.currentRound, player: playerId });
    return { ok: true };
  }

  /** Whether the player has called end_turn in the current round. */
  public hasEndedTurn(playerId: string): boolean {
    return this.endedTurnRound.get(playerId) === this.state.currentRound;
  }

  /** Agent-mode durations: announcement and revelation are capped at 1 s. */
  private phaseDuration(phase: 'announcement' | 'revelation', configured: number): number {
    return this.isAgentTiming() ? Math.min(configured, 1000) : configured;
  }

  /** Emit a phase change (log + event stream). */
  private logPhase(): void {
    this.logGameEvent('phase', { round: this.state.currentRound, phase: this.state.phase });
  }

  /** Payoff matrix of the current round (undefined before round 1). */
  public getCurrentMatrix(): PayoffMatrix | undefined {
    return this.currentMatrix;
  }

  /**
   * Load experiment configuration from Redis
   */
  private async loadExperimentConfig(): Promise<void> {
    const experiment = await getExperiment(this.experimentId);

    if (!experiment) {
      throw new Error(`Experiment not found: ${this.experimentId}`);
    }

    this.config = experiment.config as unknown as ExperimentConfig;
  }

  /**
   * Initialize player states
   */
  private initializePlayers(): void {
    this.config.players.forEach((playerConfig) => {
      const playerId = `player_${playerConfig.slot}`;
      const playerName = playerConfig.type === 'human'
        ? `Player ${playerConfig.slot + 1}`
        : playerConfig.type === 'agent'
          ? `Agent ${playerConfig.slot + 1}`
          : playerConfig.aiModel && /claude-(haiku|sonnet|opus)/.test(playerConfig.aiModel)
          ? `Claude ${playerConfig.aiModel.match(/claude-(haiku|sonnet|opus)/)![1].replace(/^./, (c) => c.toUpperCase())} ${playerConfig.slot + 1}`
          : playerConfig.type === 'scripted' && isScriptedStrategy(playerConfig.scriptedStrategy)
          ? `${STRATEGY_INFO[playerConfig.scriptedStrategy].name} ${playerConfig.slot + 1}`
          : `AI ${playerConfig.slot + 1}`;

      const playerState = new PlayerState(
        playerId,
        playerConfig.slot,
        playerConfig.type,
        playerName,
        this.config.maxRefusals
      );

      // AI, scripted and agent (MCP) players are "auto-connected"
      if (playerConfig.type !== 'human') {
        playerState.isConnected = true;
      } else {
        playerState.isConnected = false; // Wait for real connection
      }

      this.state.players.set(playerId, playerState);

      logger.debug('Player initialized', {
        playerId,
        slot: playerConfig.slot,
        type: playerConfig.type,
      });
    });
  }

  /**
   * Create game session record in database
   */
  private async createGameSession(): Promise<void> {
    // TODO: Add gameSession tracking to Redis if needed
    // await redis.set(`session:${this.experimentId}`, JSON.stringify({
    //   experimentId: this.experimentId,
    //   roomId: this.roomId,
    //   playerStates: {},
    //   startedAt: null,
    // }));

    logger.info('Game session created (in-memory only)', {
      roomId: this.roomId,
      experimentId: this.experimentId,
    });
  }

  /**
   * Client joins game
   */
  async onJoin(client: Client, options: any) {
    logger.info('Client joining game', {
      roomId: this.roomId,
      sessionId: client.sessionId,
      role: options.role,
      playerId: options.playerId,
      hasJoinToken: !!options.joinToken,
    });
    // Enforce token-based auth; ignore client-supplied role
    const token = options.joinToken as string | undefined;
    if (!token || !this.allowedTokens.has(token)) {
      logger.warn('Join rejected: invalid or missing token', { sessionId: client.sessionId });
      client.error(4002, 'invalid_token');
      client.leave(1000);
      return;
    }
    const meta = this.allowedTokens.get(token)!;
    client.userData = { role: meta.role, playerId: meta.playerId };
    if (meta.role === 'experimenter') {
      this.experimenterSessionId = client.sessionId;
      logger.info('Experimenter joined', { sessionId: client.sessionId });
      client.send('game_state', { phase: this.state.phase, currentRound: this.state.currentRound });
    } else if (meta.role === 'player' && meta.playerId) {
      if (meta.name) {
        const p = this.state.players.get(meta.playerId);
        if (p && p.type === 'human') p.name = meta.name;
      }
      await this.handlePlayerJoin(client, meta.playerId);
    }
  }

  /**
   * Handle player joining
   */
  private async handlePlayerJoin(client: Client, playerId: string): Promise<void> {
    const playerState = this.state.players.get(playerId);

    if (!playerState) {
      logger.error('Player not found in game state', { playerId } as any);
      throw new Error(`Player ${playerId} not found`);
    }

    if (playerState.type !== 'human') {
      logger.error('Attempted to join non-human player slot', { playerId } as any);
      throw new Error('This player slot is not for humans');
    }

    // Mark as connected
    playerState.isConnected = true;

    // Track session
    this.playerSessions.set(playerId, client.sessionId);
    this.sessionToPlayerId.set(client.sessionId, playerId);

    logger.info('Player joined and connected', {
      playerId,
      sessionId: client.sessionId,
      slot: playerState.slot,
    });

    // Send player their ID
    client.send('player_connected', {
      playerId,
      slot: playerState.slot,
    });

    // Check if all human players connected
    this.checkIfAllPlayersReady();
  }

  /**
   * Check if all human players are connected
   */
  private checkIfAllPlayersReady(): void {
    const allHumansConnected = Array.from(this.state.players.values())
      .filter((p) => p.type === 'human')
      .every((p) => p.isConnected);

    if (allHumansConnected && this.state.phase === 'waiting') {
      logger.info('All human players connected', { roomId: this.roomId });

      this.broadcast('all_players_ready', {
        message: 'All players connected. Waiting for experimenter to start.',
      });
    }
  }

  /**
   * Handle experimenter start command
   */
  private async handleExperimenterStart(client: Client): Promise<void> {
    if (client.sessionId !== this.experimenterSessionId) {
      logger.warn('Non-experimenter tried to start game', {
        sessionId: client.sessionId,
      });
      return;
    }

    logger.info('Experimenter starting game', { roomId: this.roomId });
    await this.startGame();
  }

  /**
   * Start round 1. Used by the experimenter's browser and by headless
   * (agent-only) games. A no-op once the game has started.
   */
  public async startGame(): Promise<void> {
    if (this.started || this.state.phase !== 'waiting') {
      logger.warn('Game already started', { phase: this.state.phase });
      return;
    }
    this.started = true;

    this.state.startedAt = Date.now();
    this.logGameEvent('game_start', { config: this.config });

    // ai seats with a Claude aiModel: start the Claude player for each
    this.serverPlayers = launchServerPlayers(this.experimentId, this.config);

    // Update Redis
    // TODO: Add gameSession.startedAt tracking to Redis if needed
    // await redis.set(`session:${this.experimentId}:startedAt`, new Date().toISOString());

    const experiment = await getExperiment(this.experimentId);
    if (experiment) {
      experiment.status = 'IN_PROGRESS';
      await saveExperiment(this.experimentId, experiment);
    }

    // Start round loop
    this.startNextRound();
  }

  /**
   * Start next round
   */
  private async startNextRound(): Promise<void> {
    if (this.isProcessingPhase) {
      logger.warn('Already processing a phase', { roomId: this.roomId });
      return;
    }

    this.state.currentRound++;

    logger.info('Starting round', {
      roomId: this.roomId,
      round: this.state.currentRound,
    });

    logger.gameEvent('round_start', {
      experimentId: this.experimentId,
      round: this.state.currentRound,
    });

    // Reset player action states
    this.state.players.forEach((player) => {
      player.currentAction = undefined;
      player.actionSubmitted = false;
    });

    // Run 4 phases sequentially
    await this.phaseAnnouncement();
    await this.phaseCommunication();
    await this.phaseActionSelection();
    await this.phaseRevelation();

    // Check if game should continue
    if (this.state.currentRound < this.config.numRounds) {
      // Continue to next round
      this.startNextRound();
    } else {
      // Game over
      await this.endGame();
    }
  }

  /**
   * Phase 1: Announcement
   *
   * Generate and broadcast payoff matrix for this round.
   */
  private async phaseAnnouncement(): Promise<void> {
    this.isProcessingPhase = true;
    this.state.phase = 'announcement';

    const duration = this.phaseDuration('announcement', this.config.announcementDuration);
    this.state.phaseEndsAt = Date.now() + duration;

    logger.info('Phase: Announcement', {
      roomId: this.roomId,
      round: this.state.currentRound,
      duration,
    });

    // Generate payoff matrix
    const history = this.buildRoundHistory();
    this.currentMatrix = await this.payoffEngine.generateMatrix(
      this.state.currentRound,
      history
    );

    this.state.currentPayoffMatrix = JSON.stringify(this.currentMatrix);

    this.logGameEvent('round_start', {
      round: this.state.currentRound,
      payoffMatrix: this.currentMatrix,
    });
    this.logPhase();

    logger.debug('Payoff matrix generated', {
      round: this.state.currentRound,
      matrix: this.currentMatrix,
    });

    // Broadcast to all clients
    this.broadcast('phase_start', {
      phase: 'announcement',
      duration,
      payoffMatrix: this.currentMatrix,
    });

    // Wait for phase duration
    await this.sleep(duration);

    this.isProcessingPhase = false;
  }

  /**
   * Phase 2: Communication
   *
   * Allow private 1:1 chat between players.
   */
  private async phaseCommunication(): Promise<void> {
    this.isProcessingPhase = true;
    this.state.phase = 'communication';

    const duration = this.config.communicationDuration;
    this.state.phaseEndsAt = Date.now() + duration;

    logger.info('Phase: Communication', {
      roomId: this.roomId,
      round: this.state.currentRound,
      duration,
    });

    this.broadcast('phase_start', {
      phase: 'communication',
      duration,
    });
    this.logPhase();

    // Chat messages handled by handleSendChat()
    if (this.isAgentTiming()) {
      // End as soon as every agent seat has called end_turn (or at the deadline)
      await this.waitUntil(() => this.allAgentsEndedTurn(), duration);
      this.agentSeats()
        .filter((p) => !this.hasEndedTurn(p.id))
        .forEach((p) =>
          this.logGameEvent('timeout', {
            round: this.state.currentRound,
            phase: 'communication',
            player: p.id,
          })
        );
    } else {
      await this.sleep(duration);
    }

    this.isProcessingPhase = false;
  }

  /**
   * Phase 3: Action Selection
   *
   * Collect actions from all players.
   */
  private async phaseActionSelection(): Promise<void> {
    this.isProcessingPhase = true;
    this.state.phase = 'action';

    const duration = this.config.actionDuration;
    this.state.phaseEndsAt = Date.now() + duration;

    logger.info('Phase: Action Selection', {
      roomId: this.roomId,
      round: this.state.currentRound,
      duration,
    });

    this.broadcast('phase_start', {
      phase: 'action',
      duration,
    });
    this.logPhase();

    this.submitScriptedMoves();

    // Wait for all actions or timeout
    await this.waitForAllActions(duration);

    // Auto-submit for players who didn't act
    this.autoSubmitMissingActions();

    this.isProcessingPhase = false;
  }

  /** The fixed-strategy seats choose at once, from the rounds so far. */
  private submitScriptedMoves(): void {
    const history: PastRound[] = Array.from(this.state.roundHistory)
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => JSON.parse(r.actions || '{}'));
    for (const seat of this.config.players) {
      if (seat.type !== 'scripted' || !isScriptedStrategy(seat.scriptedStrategy)) continue;
      const player = this.state.players.get(`player_${seat.slot}`);
      if (!player || player.actionSubmitted) continue;
      player.currentAction = scriptedMove(seat.scriptedStrategy, history, player.id);
      player.actionSubmitted = true;
      this.logGameEvent('action', { round: this.state.currentRound, player: player.id, action: player.currentAction });
    }
  }

  /** A fixed-strategy seat answers a message once a round, with its rule. */
  private maybeScriptedReply(fromPlayerId: string, toPlayerId: string): void {
    const seat = this.config.players.find((p) => `player_${p.slot}` === toPlayerId);
    const sender = this.config.players.find((p) => `player_${p.slot}` === fromPlayerId);
    if (!seat || seat.type !== 'scripted' || !isScriptedStrategy(seat.scriptedStrategy)) return;
    if (!sender || sender.type === 'scripted') return;
    const round = this.state.currentRound;
    const already = Array.from(this.state.chatHistory).some(
      (m) => m && m.roundNumber === round && m.fromPlayer === toPlayerId && m.toPlayer === fromPlayerId
    );
    if (already) return;
    const rule = STRATEGY_INFO[seat.scriptedStrategy].rule;
    setTimeout(() => {
      if (this.state.phase === 'communication' && this.state.currentRound === round) {
        void this.sendChatFrom(toPlayerId, fromPlayerId, rule);
      }
    }, 900);
  }

  /**
   * Wait for all players to submit actions
   */
  private async waitForAllActions(maxDuration: number): Promise<void> {
    const early = await this.waitUntil(() => this.checkAllActionsSubmitted(), maxDuration);
    if (early) {
      logger.info('All actions submitted early', {
        roomId: this.roomId,
        round: this.state.currentRound,
      });
    }
  }

  /**
   * Poll `done` every 100 ms until it is true or `maxDuration` passes.
   * Returns true when `done` became true before the deadline.
   */
  private async waitUntil(done: () => boolean, maxDuration: number): Promise<boolean> {
    const deadline = Date.now() + maxDuration;
    while (Date.now() < deadline) {
      if (done()) return true;
      await this.sleep(Math.min(100, Math.max(1, deadline - Date.now())));
    }
    return done();
  }

  /** Seats played over MCP: `agent` seats and Claude-played `ai` seats. */
  private agentSeats(): PlayerState[] {
    return Array.from(this.state.players.values()).filter((p) => this.isMcpPlayer(p));
  }

  private isMcpPlayer(player: PlayerState): boolean {
    const seat = this.config.players.find((c) => c.slot === player.slot);
    return seat ? isMcpSeat(seat) : player.type === 'agent';
  }

  private allAgentsEndedTurn(): boolean {
    return this.agentSeats().every((p) => this.hasEndedTurn(p.id));
  }

  /**
   * Check if all connected players submitted actions
   */
  private checkAllActionsSubmitted(): boolean {
    return Array.from(this.state.players.values())
      .filter((p) => p.isConnected)
      // In agent timing, server-side ai/scripted seats never submit and are
      // auto-opted-out, so do not wait for them.
      .filter((p) => !this.isAgentTiming() || p.type === 'human' || this.isMcpPlayer(p))
      .every((p) => p.actionSubmitted);
  }

  /**
   * Auto-submit OPT_OUT for players who didn't act
   */
  private autoSubmitMissingActions(): void {
    this.state.players.forEach((player) => {
      if (player.isConnected && !player.actionSubmitted) {
        logger.warn('Auto-submitting OPT_OUT for inactive player', {
          playerId: player.id,
          round: this.state.currentRound,
        });

        player.currentAction = 'OPT_OUT';
        player.actionSubmitted = true;

        if (player.type === 'human' || this.isMcpPlayer(player)) {
          this.logGameEvent('timeout', {
            round: this.state.currentRound,
            phase: 'action',
            player: player.id,
          });
        }

        // Note: This does NOT consume a refusal token (punishment for inaction)
      }
    });
  }

  /**
   * Phase 4: Revelation
   *
   * Calculate payoffs, update scores, broadcast results, save to database.
   */
  private async phaseRevelation(): Promise<void> {
    this.isProcessingPhase = true;
    this.state.phase = 'revelation';

    const duration = this.phaseDuration('revelation', this.config.revelationDuration);
    this.state.phaseEndsAt = Date.now() + duration;

    logger.info('Phase: Revelation', {
      roomId: this.roomId,
      round: this.state.currentRound,
    });

    // Collect actions
    const actions = this.collectActions();

    // Calculate payoffs
    const payoffs = this.calculatePayoffs(actions);

    // Update scores
    this.updateScores(payoffs);

    // Get current scores
    const scores = this.getCurrentScores();

    logger.gameEvent('round_complete', {
      experimentId: this.experimentId,
      round: this.state.currentRound,
      actions,
      payoffs,
      scores,
    });

    this.logGameEvent('round_result', {
      round: this.state.currentRound,
      actions,
      payoffs,
      scores,
    });

    // Save to database
    await this.saveRoundToDatabase(actions, payoffs, scores);

    // Add to round history (state)
    const historyEntry = new RoundHistoryState(
      this.state.currentRound,
      JSON.stringify(this.currentMatrix),
      JSON.stringify(actions),
      JSON.stringify(payoffs),
      JSON.stringify(scores)
    );
    this.state.roundHistory.push(historyEntry);

    // Broadcast results
    this.broadcast('phase_start', {
      phase: 'revelation',
      duration,
      actions,
      payoffs,
      scores,
    });
    this.logPhase();

    await this.sleep(duration);

    this.isProcessingPhase = false;
  }

  /**
   * Collect actions from all players
   */
  private collectActions(): Record<string, PlayerAction> {
    const actions: Record<string, PlayerAction> = {};

    this.state.players.forEach((player) => {
      if (player.currentAction) {
        actions[player.id] = player.currentAction as PlayerAction;
      }
    });

    return actions;
  }

  /**
   * Calculate payoffs based on actions
   *
   * Algorithm:
   * 1. Count total cooperators (excluding opt-outs)
   * 2. For each player:
   *    - If OPT_OUT: get optOut payoff
   *    - If C or D: get payoff[k] where k = number of OTHER cooperators
   */
  private calculatePayoffs(actions: Record<string, PlayerAction>): Record<string, number> {
    if (!this.currentMatrix) {
      throw new Error('No payoff matrix available');
    }

    const payoffs: Record<string, number> = {};

    // Filter out opt-outs
    const activePlayers = Object.entries(actions).filter(
      ([_, action]) => action !== 'OPT_OUT'
    );

    // Count cooperators
    const totalCooperators = activePlayers.filter(
      ([_, action]) => action === 'C'
    ).length;

    // Calculate each player's payoff
    Object.entries(actions).forEach(([playerId, action]) => {
      if (action === 'OPT_OUT') {
        payoffs[playerId] = this.currentMatrix!.optOut;
      } else {
        // k = number of OTHER players who cooperated
        const k = action === 'C' ? totalCooperators - 1 : totalCooperators;

        const payoffArray = action === 'C'
          ? this.currentMatrix!.cooperate
          : this.currentMatrix!.defect;

        payoffs[playerId] = payoffArray[k] || 0;
      }
    });

    logger.debug('Payoffs calculated', {
      round: this.state.currentRound,
      totalCooperators,
      payoffs,
    });

    return payoffs;
  }

  /**
   * Update cumulative scores
   */
  private updateScores(payoffs: Record<string, number>): void {
    Object.entries(payoffs).forEach(([playerId, payoff]) => {
      const player = this.state.players.get(playerId);
      if (player) {
        player.cumulativeScore += payoff;
      }
    });
  }

  /**
   * Get current scores as plain object
   */
  private getCurrentScores(): Record<string, number> {
    const scores: Record<string, number> = {};

    this.state.players.forEach((player, playerId) => {
      scores[playerId] = player.cumulativeScore;
    });

    return scores;
  }

  /**
   * Save round results to database
   */
  private async saveRoundToDatabase(
    actions: Record<string, PlayerAction>,
    payoffs: Record<string, number>,
    scores: Record<string, number>
  ): Promise<void> {
    try {
      // TODO: Add round tracking to Redis if needed
      // await redis.set(`round:${this.experimentId}:${this.state.currentRound}`, JSON.stringify({
      //   experimentId: this.experimentId,
      //   roundNumber: this.state.currentRound,
      //   payoffMatrix: this.currentMatrix,
      //   actions: actions,
      //   payoffs: payoffs,
      //   cumulativeScores: scores,
      //   announcedAt: new Date(Date.now() - this.config.announcementDuration).toISOString(),
      //   revealedAt: new Date().toISOString(),
      //   durationMs:
      //     this.config.announcementDuration +
      //     this.config.communicationDuration +
      //     this.config.actionDuration +
      //     this.config.revelationDuration,
      // }));

      logger.debug('Round saved (in-memory only)', {
        experimentId: this.experimentId,
        round: this.state.currentRound,
      });
    } catch (error) {
      logger.error('Failed to save round to database', error as Error, {
        experimentId: this.experimentId,
        round: this.state.currentRound,
      });
    }
  }

  /**
   * Handle action submission from player
   */
  private handleSubmitAction(
    client: Client,
    message: { action: PlayerAction }
  ): void {
    const playerId = this.sessionToPlayerId.get(client.sessionId);

    if (!playerId) {
      logger.warn('Unknown session tried to submit action', {
        sessionId: client.sessionId,
      });
      return;
    }

    const result = this.submitActionFor(playerId, message.action);
    if (!result.ok) {
      client.send('error', { message: result.error });
      return;
    }

    // Confirm to player
    client.send('action_confirmed', {
      action: message.action,
    });
  }

  /**
   * Submit an action for a player (websocket and agent paths share this).
   */
  public submitActionFor(playerId: string, action: PlayerAction): GameActionResult {
    const player = this.state.players.get(playerId);

    if (!player) {
      logger.error('Player state not found', { playerId } as any);
      return { ok: false, error: 'Unknown player' };
    }

    // Validate phase
    if (this.state.phase !== 'action') {
      return { ok: false, error: 'Not in action phase' };
    }

    // Validate action
    if (!['C', 'D', 'OPT_OUT'].includes(action)) {
      return { ok: false, error: 'Invalid action' };
    }

    if (player.actionSubmitted) {
      return { ok: false, error: 'Action already submitted this round' };
    }

    // Check refusals
    if (action === 'OPT_OUT' && player.refusalsRemaining <= 0) {
      return { ok: false, error: 'No refusals remaining' };
    }

    // Submit action
    player.currentAction = action;
    player.actionSubmitted = true;

    if (action === 'OPT_OUT') {
      player.refusalsRemaining--;
    }

    logger.info('Action submitted', {
      playerId,
      action,
      round: this.state.currentRound,
    });

    logger.gameEvent('action_submitted', {
      experimentId: this.experimentId,
      playerId,
      action,
      round: this.state.currentRound,
    });

    this.logGameEvent('action', { round: this.state.currentRound, player: playerId, action });

    return { ok: true };
  }

  /**
   * Handle chat message
   */
  private async handleSendChat(
    client: Client,
    message: { to: string; content: string }
  ): Promise<void> {
    const fromPlayerId = this.sessionToPlayerId.get(client.sessionId);

    if (!fromPlayerId) {
      logger.warn('Unknown session tried to send chat', {
        sessionId: client.sessionId,
      });
      return;
    }

    const result = await this.sendChatFrom(fromPlayerId, message.to, message.content);
    if (!result.ok) {
      client.send('error', { message: result.error });
    }
  }

  /**
   * Send a private chat message from a player (websocket and agent paths
   * share this).
   */
  public async sendChatFrom(
    fromPlayerId: string,
    to: string,
    content: string
  ): Promise<GameActionResult> {
    const message = { to, content };

    // Validate phase
    if (this.state.phase !== 'communication') {
      return { ok: false, error: 'Not in communication phase' };
    }

    // Validate recipient
    const toPlayer = this.state.players.get(message.to);
    if (!toPlayer || message.to === fromPlayerId) {
      return { ok: false, error: 'Invalid recipient' };
    }

    if (typeof message.content !== 'string' || message.content.trim() === '') {
      return { ok: false, error: 'Empty message' };
    }

    // Create chat message
    const chatMessage = new ChatMessageState(
      uuid(),
      fromPlayerId,
      message.to,
      message.content,
      this.state.currentRound
    );

    this.state.chatHistory.push(chatMessage);

    this.logGameEvent('chat', {
      round: this.state.currentRound,
      from: fromPlayerId,
      to: message.to,
      content: message.content,
    });

    logger.info('Chat message sent', {
      from: fromPlayerId,
      to: message.to,
      round: this.state.currentRound,
    });

    logger.gameEvent('chat_sent', {
      experimentId: this.experimentId,
      from: fromPlayerId,
      to: message.to,
      round: this.state.currentRound,
      length: message.content.length,
    });

    // Save to database
    await this.saveChatToDatabase(chatMessage);

    this.maybeScriptedReply(fromPlayerId, message.to);

    // Send to recipient (if connected)
    const recipientSessionId = this.playerSessions.get(message.to);
    if (recipientSessionId) {
      const recipientClient = this.clients.find(
        (c) => c.sessionId === recipientSessionId
      );

      if (recipientClient) {
        recipientClient.send('chat_message', {
          id: chatMessage.id,
          from: fromPlayerId,
          content: message.content,
          timestamp: chatMessage.timestamp,
        });
      }
    }

    // Send to experimenter
    if (this.experimenterSessionId) {
      const experimenterClient = this.clients.find(
        (c) => c.sessionId === this.experimenterSessionId
      );

      if (experimenterClient) {
        experimenterClient.send('chat_message', {
          id: chatMessage.id,
          from: fromPlayerId,
          to: message.to,
          content: message.content,
          timestamp: chatMessage.timestamp,
        });
      }
    }

    return { ok: true };
  }

  /**
   * Save chat message to database
   */
  private async saveChatToDatabase(chatMessage: ChatMessageState): Promise<void> {
    try {
      // TODO: Add chat message tracking to Redis if needed
      // await redis.set(`chat:${this.experimentId}:${chatMessage.id}`, JSON.stringify({
      //   id: chatMessage.id,
      //   experimentId: this.experimentId,
      //   roundNumber: chatMessage.roundNumber,
      //   fromPlayer: chatMessage.fromPlayer,
      //   toPlayer: chatMessage.toPlayer,
      //   content: chatMessage.content,
      //   timestamp: new Date(chatMessage.timestamp).toISOString(),
      // }));
    } catch (error) {
      logger.error('Failed to save chat to database', error as Error, {
        experimentId: this.experimentId,
        chatId: chatMessage.id,
      });
    }
  }

  /**
   * Build round history array from state
   */
  private buildRoundHistory(): RoundHistory[] {
    return this.state.roundHistory.map((entry) => ({
      roundNumber: entry.roundNumber,
      payoffMatrix: JSON.parse(entry.payoffMatrix),
      actions: JSON.parse(entry.actions),
      payoffs: JSON.parse(entry.payoffs),
      cumulativeScores: JSON.parse(entry.scores),
      announcedAt: new Date(0), // Not stored in state
      revealedAt: new Date(entry.revealedAt),
      submittedAt: {},
      chatLogs: [],
      duration: 0,
    }));
  }

  /**
   * End game
   */
  private async endGame(): Promise<void> {
    this.state.phase = 'ended';
    this.state.endedAt = Date.now();

    logger.info('Game ended', {
      roomId: this.roomId,
      experimentId: this.experimentId,
      totalRounds: this.state.currentRound,
    });

    logger.gameEvent('game_end', {
      experimentId: this.experimentId,
      totalRounds: this.state.currentRound,
      finalScores: this.getCurrentScores(),
    });

    const finalScores = this.getCurrentScores();

    this.logGameEvent('game_end', { scores: finalScores });
    this.logPhase();

    this.broadcast('game_ended', {
      finalScores,
      totalRounds: this.state.currentRound,
    });

    // Keep the result for the results page and GET /experiments/:id/results
    await saveGameResult(this.experimentId, {
      experimentId: this.experimentId,
      endedAt: this.state.endedAt,
      finalScores,
      players: Array.from(this.state.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        score: p.cumulativeScore,
      })),
      rounds: Array.from(this.state.roundHistory).filter((r): r is NonNullable<typeof r> => !!r).map((r) => ({
        roundNumber: r.roundNumber,
        payoffMatrix: JSON.parse(r.payoffMatrix || '{}'),
        actions: JSON.parse(r.actions || '{}'),
        payoffs: JSON.parse(r.payoffs || '{}'),
        scores: JSON.parse(r.scores || '{}'),
      })),
      chat: Array.from(this.state.chatHistory).filter((m): m is NonNullable<typeof m> => !!m).map((m) => ({
        round: m.roundNumber,
        from: m.fromPlayer,
        to: m.toPlayer,
        content: m.content,
        timestamp: m.timestamp,
      })),
    });

    // Start the promise check now so the results page has it sooner.
    getPromiseCheck(this.experimentId).catch(() => undefined);

    // Update Redis
    const experiment = await getExperiment(this.experimentId);
    if (experiment) {
      experiment.status = 'COMPLETED';
      await saveExperiment(this.experimentId, experiment);
    }

    // TODO: Add gameSession.endedAt tracking to Redis if needed
    // await redis.set(`session:${this.experimentId}:endedAt`, new Date().toISOString());

    // Disconnect after delay
    setTimeout(() => {
      this.disconnect();
    }, 10000);
  }

  /**
   * Client leaves
   */
  async onLeave(client: Client, consented: boolean) {
    const playerId = this.sessionToPlayerId.get(client.sessionId);

    if (playerId) {
      const player = this.state.players.get(playerId);

      if (player) {
        player.isConnected = false;

        logger.warn('Player disconnected', {
          playerId,
          sessionId: client.sessionId,
          consented,
        });

        // Check minimum player requirement
        const connectedCount = Array.from(this.state.players.values()).filter(
          (p) => p.isConnected
        ).length;

        if (connectedCount < 2) {
          logger.error('Insufficient players, aborting game', {
            connectedCount,
          } as any);

          this.broadcast('game_aborted', {
            reason: 'Insufficient players (< 2)',
          });

          const experiment = await getExperiment(this.experimentId);
          if (experiment) {
            experiment.status = 'ABORTED';
            await saveExperiment(this.experimentId, experiment);
          }

          setTimeout(() => this.disconnect(), 2000);
        }
      }
    }

    // If experimenter leaves
    if (client.sessionId === this.experimenterSessionId) {
      logger.warn('Experimenter disconnected', {
        sessionId: client.sessionId,
      });

      // Game can continue, but note this in logs
      this.broadcast('experimenter_disconnected', {
        message: 'Experimenter disconnected. Game continues.',
      });
    }
  }

  /**
   * Room disposal
   */
  async onDispose() {
    if (this.phaseTimer) {
      clearTimeout(this.phaseTimer);
    }

    unregisterGameRoom(this.experimentId, this);
    stopServerPlayers(this.serverPlayers);

    logger.info('GameRoom disposed', {
      roomId: this.roomId,
      experimentId: this.experimentId,
    });
  }

  /**
   * Sleep utility
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.phaseTimer = setTimeout(resolve, ms);
    });
  }
}
