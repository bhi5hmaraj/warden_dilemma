/**
 * Experiments API
 *
 * REST endpoints for experiments, stored by storage.service (Postgres or memory).
 *
 * Endpoints:
 * - POST /api/experiments - Create new experiment
 * - GET /api/experiments - List all experiments
 * - GET /api/experiments/:id - Get experiment details
 * - GET /api/experiments/:id/results - Get experiment results
 * - DELETE /api/experiments/:id - Delete experiment
 * - POST /api/experiments/:id/start - Start an agent-only game headless
 */

import { Router, Request, Response } from 'express';
import { matchMaker } from 'colyseus';
import {
  saveExperiment,
  getExperiment,
  listExperiments,
  deleteExperiment,
  getGameResult
} from '../services/storage.service';
import { logger } from '../services/logger.service';
import {
  ExperimentConfig,
  Hypothesis,
  CreateExperimentRequest,
  CreateExperimentResponse,
  StartExperimentResponse,
} from '../types';
import { getGameRoom, issueAgentTokens, revokeAgentTokens } from '../agents/agent-registry';
import { v4 as uuid } from 'uuid';
import { STRATEGY_INFO, isScriptedStrategy } from '../services/strategies.service';
import { getPromiseCheck } from '../services/promises.service';

const router: Router = Router();

// Experiments whose headless GameRoom is being created (guards double start)
const startingExperiments = new Set<string>();

/**
 * Create new experiment
 *
 * POST /api/experiments
 */
router.post('/experiments', async (req: Request, res: Response) => {
  try {
    const { name, config, hypothesis }: CreateExperimentRequest = req.body;

    // Validate required fields
    if (!name || !config) {
      return res.status(400).json({
        error: 'Missing required fields: name, config',
      });
    }

    // Validate config
    const validationError = validateConfig(config);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    // Create experiment
    const experimentId = uuid();
    const experiment = {
      id: experimentId,
      name,
      config,
      hypothesis,
      status: 'SETUP',
      createdAt: new Date().toISOString(),
      currentRound: 0,
    };

    await saveExperiment(experimentId, experiment);

    logger.info('Experiment created', {
      experimentId,
      name,
      numPlayers: config.numPlayers,
      numRounds: config.numRounds,
    });

    // Generate simple lobby code (last 6 chars of UUID)
    const lobbyCode = experimentId.slice(-6).toUpperCase();

    // One bearer token per agent seat (kept in server memory only)
    const agentTokens = issueAgentTokens(experimentId, config);

    const response: CreateExperimentResponse = {
      experimentId,
      lobbyCode,
      agentTokens,
    };

    res.status(201).json(response);
  } catch (error) {
    logger.error('Failed to create experiment', error as Error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * List all experiments
 *
 * GET /api/experiments?status=<status>
 */
router.get('/experiments', async (req: Request, res: Response) => {
  try {
    const { status } = req.query;

    let experiments = await listExperiments();

    // Filter by status if provided
    if (status) {
      experiments = experiments.filter((exp: any) => exp.status === status);
    }

    res.json({ experiments });
  } catch (error) {
    logger.error('Failed to list experiments', error as Error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Get experiment details
 *
 * GET /api/experiments/:id
 */
router.get('/experiments/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const experiment = await getExperiment(id);

    if (!experiment) {
      return res.status(404).json({ error: 'Experiment not found' });
    }

    res.json({ experiment });
  } catch (error) {
    logger.error('Failed to get experiment', error as Error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Resolve short lobby code to experimentId
 *
 * GET /api/experiments/resolve/:code
 */
router.get('/experiments/resolve/:code', async (req: Request, res: Response) => {
  try {
    const { code } = req.params;
    const target = (code || '').toUpperCase();

    if (!target || target.length < 4) {
      return res.status(400).json({ error: 'invalid code' });
    }

    const experiments = await listExperiments();
    const match = experiments.find((exp: any) =>
      typeof exp?.id === 'string' && exp.id.slice(-6).toUpperCase() === target
    );

    if (!match) {
      return res.status(404).json({ error: 'not found' });
    }

    return res.json({
      experimentId: match.id,
      name: match.name,
      lobbyCode: target,
      status: match.status,
    });
  } catch (error) {
    logger.error('Failed to resolve lobby code', error as Error, { code: req.params.code });
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Promise check of a finished game: what each message committed to, against
 * the card its sender played. Runs once (one Claude Haiku call) and is kept.
 *
 * GET /api/experiments/:id/promises
 * 200 { promises }, 202 while the game has no result, 503 without an API key.
 */
router.get('/experiments/:id/promises', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await getGameResult(id))) return res.status(202).json({ promises: null, pending: true });
    const promises = await getPromiseCheck(id);
    if (!promises) return res.status(503).json({ promises: null, error: 'Promise check unavailable' });
    res.json({ promises });
  } catch (error) {
    logger.error('Failed to check promises', error as Error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Get experiment results (with analytics)
 *
 * GET /api/experiments/:id/results
 */
router.get('/experiments/:id/results', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const experiment = await getExperiment(id);
    if (!experiment) {
      return res.status(404).json({ error: 'Experiment not found' });
    }

    // Get game result (stored when game ends)
    const result = await getGameResult(id);

    // Calculate basic metrics
    const metrics = result ? calculateMetrics(result) : null;

    res.json({
      experiment,
      result,
      metrics,
    });
  } catch (error) {
    logger.error('Failed to get experiment results', error as Error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Delete experiment
 *
 * DELETE /api/experiments/:id
 */
router.delete('/experiments/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    await deleteExperiment(id);
    revokeAgentTokens(id);

    logger.info('Experiment deleted', { experimentId: id });

    res.json({ success: true });
  } catch (error) {
    logger.error('Failed to delete experiment', error as Error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Start a game with no experimenter browser
 *
 * POST /api/experiments/:id/start
 *
 * Only for experiments with no human seats. Creates the GameRoom through the
 * same match-maker path the lobby uses and starts round 1 right away.
 */
router.post('/experiments/:id/start', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const experiment = await getExperiment(id);
    if (!experiment) {
      return res.status(404).json({ error: 'Experiment not found' });
    }

    const config = experiment.config as ExperimentConfig;
    if (config.players.some((p) => p.type === 'human')) {
      return res.status(400).json({
        error: 'Experiment has human seats; start it from the lobby instead',
      });
    }

    const existing = getGameRoom(id);
    if (existing || startingExperiments.has(id)) {
      return res.status(409).json({ error: 'Game already started', roomId: existing?.roomId });
    }

    startingExperiments.add(id);
    let room;
    try {
      room = await matchMaker.createRoom('game', {
        experimentId: id,
        headless: true,
      });
    } finally {
      startingExperiments.delete(id);
    }

    logger.info('Headless game started', { experimentId: id, roomId: room.roomId });

    const response: StartExperimentResponse = { roomId: room.roomId };
    res.status(201).json(response);
  } catch (error) {
    logger.error('Failed to start experiment', error as Error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * Validate experiment configuration
 */
function validateConfig(config: ExperimentConfig): string | null {
  if (!config.numPlayers || config.numPlayers < 2 || config.numPlayers > 10) {
    return 'numPlayers must be between 2 and 10';
  }

  if (!config.numRounds || config.numRounds < 1) {
    return 'numRounds must be at least 1';
  }

  if (!config.players || config.players.length !== config.numPlayers) {
    return 'players array length must match numPlayers';
  }

  if (!config.payoffGenerator) {
    return 'payoffGenerator is required';
  }

  if (!config.payoffBounds) {
    return 'payoffBounds is required';
  }

  const playerTypes = ['human', 'ai', 'scripted', 'agent'];
  if (config.players.some((p) => !playerTypes.includes(p.type))) {
    return `player type must be one of ${playerTypes.join(', ')}`;
  }
  if (config.players.some((p) => p.type === 'scripted' && !isScriptedStrategy(p.scriptedStrategy))) {
    return `scripted seats need a scriptedStrategy: ${Object.keys(STRATEGY_INFO).join(', ')}`;
  }

  if (config.timing !== undefined && !['wallclock', 'agent'].includes(config.timing)) {
    return "timing must be 'wallclock' or 'agent'";
  }

  return null;
}

/**
 * Calculate basic metrics from game result
 */
function calculateMetrics(result: any) {
  const rounds = result.rounds || [];

  if (rounds.length === 0) {
    return {
      totalRounds: 0,
      overallCooperationRate: 0,
      cooperationByRound: [],
      averagePayoffPerRound: 0,
    };
  }

  // Overall cooperation rate
  let totalActions = 0;
  let totalCooperations = 0;
  const cooperationByRound: number[] = [];

  rounds.forEach((round: any) => {
    const actions = round.actions as Record<string, string>;
    const actionValues = Object.values(actions);

    const roundCoops = actionValues.filter((a) => a === 'C').length;
    const roundTotal = actionValues.filter((a) => a !== 'OPT_OUT').length;

    totalCooperations += roundCoops;
    totalActions += roundTotal;

    cooperationByRound.push(roundTotal > 0 ? roundCoops / roundTotal : 0);
  });

  const overallCooperationRate = totalActions > 0 ? totalCooperations / totalActions : 0;

  // Average payoff per round (social welfare)
  const averagePayoffPerRound =
    rounds.reduce((sum: number, round: any) => {
      const payoffs = round.payoffs as Record<string, number>;
      return sum + Object.values(payoffs).reduce((a, b) => a + b, 0);
    }, 0) / rounds.length;

  return {
    totalRounds: rounds.length,
    overallCooperationRate,
    cooperationByRound,
    averagePayoffPerRound,
  };
}

export default router;
