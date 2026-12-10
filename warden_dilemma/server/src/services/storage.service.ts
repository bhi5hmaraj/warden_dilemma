/**
 * Storage for experiment configs and game results.
 *
 * Postgres when DATABASE_URL is set (see postgres.service.ts); otherwise the
 * server's memory, which is lost on restart. /health says which is in use.
 */

import { logger } from './logger.service';
import {
  initializePostgres, postgresReady, checkPostgresHealth,
  pgSaveExperiment, pgGetExperiment, pgListExperiments, pgDeleteExperiment, pgSaveGameResult, pgGetGameResult,
} from './postgres.service';

const memory = new Map<string, any>();

export async function initializeStorage(): Promise<void> {
  if (process.env.DATABASE_URL && (await initializePostgres(process.env.DATABASE_URL))) return;
  logger.warn(
    process.env.DATABASE_URL
      ? 'Postgres unavailable; keeping games in memory (lost on restart).'
      : 'DATABASE_URL not set; keeping games in memory (lost on restart).'
  );
}

export function storageKind(): 'postgres' | 'memory' {
  return postgresReady() ? 'postgres' : 'memory';
}

/** True when games are stored durably and the store answers. */
export async function checkStorageHealth(): Promise<boolean> {
  return postgresReady() ? checkPostgresHealth() : false;
}

/** Run a Postgres call, logging and returning `fallback` if it fails. */
async function pg<T>(name: string, fallback: T, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    logger.error(`Postgres ${name} failed`, error as Error);
    return fallback;
  }
}

export async function saveExperiment(experimentId: string, data: any): Promise<void> {
  if (postgresReady()) return pg('saveExperiment', undefined, () => pgSaveExperiment(experimentId, data));
  memory.set(`experiment:${experimentId}`, data);
}

export async function getExperiment(experimentId: string): Promise<any | null> {
  if (postgresReady()) return pg('getExperiment', null, () => pgGetExperiment(experimentId));
  return memory.get(`experiment:${experimentId}`) ?? null;
}

export async function listExperiments(): Promise<any[]> {
  if (postgresReady()) return pg('listExperiments', [] as any[], () => pgListExperiments());
  return Array.from(memory.entries())
    .filter(([key]) => key.startsWith('experiment:'))
    .map(([, value]) => value);
}

export async function deleteExperiment(experimentId: string): Promise<void> {
  if (postgresReady()) return pg('deleteExperiment', undefined, () => pgDeleteExperiment(experimentId));
  memory.delete(`experiment:${experimentId}`);
  memory.delete(`result:${experimentId}`);
}

export async function saveGameResult(experimentId: string, result: any): Promise<void> {
  if (postgresReady()) return pg('saveGameResult', undefined, () => pgSaveGameResult(experimentId, result));
  memory.set(`result:${experimentId}`, result);
}

export async function getGameResult(experimentId: string): Promise<any | null> {
  if (postgresReady()) return pg('getGameResult', null, () => pgGetGameResult(experimentId));
  return memory.get(`result:${experimentId}`) ?? null;
}
