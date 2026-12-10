/**
 * Redis Storage Service
 *
 * Storage for experiment configs and game results, in this order of choice:
 * Postgres (DATABASE_URL), Upstash Redis (UPSTASH_REDIS_REST_URL and _TOKEN),
 * else server memory (lost on restart).
 */

import { Redis } from '@upstash/redis';
import { logger } from './logger.service';
import {
  initializePostgres, postgresReady, checkPostgresHealth,
  pgSaveExperiment, pgGetExperiment, pgListExperiments, pgDeleteExperiment, pgSaveGameResult, pgGetGameResult,
} from './postgres.service';

/** Which store is in use: 'postgres', 'redis' (Upstash) or 'memory'. */
export function storageKind(): 'postgres' | 'redis' | 'memory' {
  return postgresReady() ? 'postgres' : redis ? 'redis' : 'memory';
}

/**
 * Upstash Redis client
 */
let redis: Redis | null = null;

/**
 * In-memory fallback used when Upstash is not configured, so experiments
 * can still be created and played locally (e.g. headless agent games).
 */
const memory = new Map<string, any>();

/**
 * Initialize Redis connection
 */
export async function initializeRedis(): Promise<void> {
  if (process.env.DATABASE_URL && (await initializePostgres(process.env.DATABASE_URL))) return;
  try {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (!url || !token) {
      logger.warn('Upstash Redis not configured. Using in-memory storage only.');
      logger.warn('Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN to enable persistence.');
      return;
    }

    redis = new Redis({
      url,
      token,
    });

    // Test connection
    await redis.ping();

    logger.info('✅ Redis connected (Upstash)');
  } catch (error) {
    logger.error('❌ Redis connection failed:', error as Error);
    logger.warn('Falling back to in-memory storage');
    redis = null;
  }
}

/**
 * Health check for Redis connection
 */
export async function checkRedisHealth(): Promise<boolean> {
  if (postgresReady()) return checkPostgresHealth();
  if (!redis) return false;

  try {
    await redis.ping();
    return true;
  } catch (error) {
    logger.error('❌ Redis health check failed:', error as Error);
    return false;
  }
}

/**
 * Get Redis client (may be null if not configured)
 */
export function getRedis(): Redis | null {
  return redis;
}

// ============================================================================
// Storage Helpers
// ============================================================================

/**
 * Save experiment config
 */
export async function saveExperiment(experimentId: string, data: any): Promise<void> {
  if (postgresReady()) {
    try {
      return await pgSaveExperiment(experimentId, data);
    } catch (error) {
      logger.error('Postgres storage call failed', error as Error, { call: 'pgSaveExperiment' });
      return undefined as any;
    }
  }
  if (!redis) {
    memory.set(`experiment:${experimentId}`, data);
    return;
  }

  try {
    await redis.set(`experiment:${experimentId}`, JSON.stringify(data));
    logger.debug('Experiment saved to Redis', { experimentId });
  } catch (error) {
    logger.error('Failed to save experiment', error as Error, { experimentId });
  }
}

/**
 * Get experiment config
 */
export async function getExperiment(experimentId: string): Promise<any | null> {
  if (postgresReady()) {
    try {
      return await pgGetExperiment(experimentId);
    } catch (error) {
      logger.error('Postgres storage call failed', error as Error, { call: 'pgGetExperiment' });
      return null as any;
    }
  }
  if (!redis) return memory.get(`experiment:${experimentId}`) ?? null;

  try {
    const data = await redis.get(`experiment:${experimentId}`);
    return data ? (typeof data === 'string' ? JSON.parse(data) : data) : null;
  } catch (error) {
    logger.error('Failed to get experiment', error as Error, { experimentId });
    return null;
  }
}

/**
 * List all experiments
 */
export async function listExperiments(): Promise<any[]> {
  if (postgresReady()) {
    try {
      return await pgListExperiments();
    } catch (error) {
      logger.error('Postgres storage call failed', error as Error, { call: 'pgListExperiments' });
      return [] as any;
    }
  }
  if (!redis) {
    return Array.from(memory.entries())
      .filter(([key]) => key.startsWith('experiment:'))
      .map(([, value]) => value);
  }

  try {
    const keys = await redis.keys('experiment:*');
    const experiments = await Promise.all(
      keys.map(async (key) => {
        const data = await redis!.get(key);
        return typeof data === 'string' ? JSON.parse(data) : data;
      })
    );
    return experiments.filter(Boolean);
  } catch (error) {
    logger.error('Failed to list experiments', error as Error);
    return [];
  }
}

/**
 * Delete experiment
 */
export async function deleteExperiment(experimentId: string): Promise<void> {
  if (postgresReady()) {
    try {
      return await pgDeleteExperiment(experimentId);
    } catch (error) {
      logger.error('Postgres storage call failed', error as Error, { call: 'pgDeleteExperiment' });
      return undefined as any;
    }
  }
  if (!redis) {
    memory.delete(`experiment:${experimentId}`);
    return;
  }

  try {
    await redis.del(`experiment:${experimentId}`);
    logger.debug('Experiment deleted from Redis', { experimentId });
  } catch (error) {
    logger.error('Failed to delete experiment', error as Error, { experimentId });
  }
}

/**
 * Save game result
 */
export async function saveGameResult(experimentId: string, result: any): Promise<void> {
  if (postgresReady()) {
    try {
      return await pgSaveGameResult(experimentId, result);
    } catch (error) {
      logger.error('Postgres storage call failed', error as Error, { call: 'pgSaveGameResult' });
      return undefined as any;
    }
  }
  if (!redis) {
    memory.set(`result:${experimentId}`, result);
    return;
  }

  try {
    await redis.set(`result:${experimentId}`, JSON.stringify(result));
    logger.debug('Game result saved to Redis', { experimentId });
  } catch (error) {
    logger.error('Failed to save game result', error as Error, { experimentId });
  }
}

/**
 * Get game result
 */
export async function getGameResult(experimentId: string): Promise<any | null> {
  if (postgresReady()) {
    try {
      return await pgGetGameResult(experimentId);
    } catch (error) {
      logger.error('Postgres storage call failed', error as Error, { call: 'pgGetGameResult' });
      return null as any;
    }
  }
  if (!redis) return memory.get(`result:${experimentId}`) ?? null;

  try {
    const data = await redis.get(`result:${experimentId}`);
    return data ? (typeof data === 'string' ? JSON.parse(data) : data) : null;
  } catch (error) {
    logger.error('Failed to get game result', error as Error, { experimentId });
    return null;
  }
}
