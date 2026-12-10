/**
 * Postgres storage for experiments and game results.
 *
 * Used when DATABASE_URL is set (Railway's Postgres sets it). Each experiment
 * and each finished game is one row with its JSON in a jsonb column, so runs
 * survive restarts and can be queried with SQL, e.g.
 *
 *   select data->'finalScores' from game_results order by ended_at desc;
 */

import { Pool } from 'pg';
import { logger } from './logger.service';

let pool: Pool | null = null;

const SCHEMA = `
create table if not exists experiments (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists game_results (
  experiment_id text primary key,
  data jsonb not null,
  ended_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists game_results_ended_at on game_results (ended_at desc);
`;

/** Connect and create the tables. Returns false (and stays off) on failure. */
export async function initializePostgres(url: string): Promise<boolean> {
  try {
    const local = /@(localhost|127\.0\.0\.1|[^/]*\.railway\.internal)[:/]/.test(url);
    pool = new Pool({
      connectionString: url,
      max: 5,
      ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: false },
    });
    await pool.query(SCHEMA);
    logger.info('✅ Postgres connected; experiments and results are stored');
    return true;
  } catch (error) {
    logger.error('❌ Postgres connection failed', error as Error);
    await pool?.end().catch(() => undefined);
    pool = null;
    return false;
  }
}

export function postgresReady(): boolean {
  return pool !== null;
}

export async function checkPostgresHealth(): Promise<boolean> {
  if (!pool) return false;
  try {
    await pool.query('select 1');
    return true;
  } catch {
    return false;
  }
}

export async function pgSaveExperiment(id: string, data: unknown): Promise<void> {
  await pool!.query(
    `insert into experiments (id, data) values ($1, $2)
     on conflict (id) do update set data = excluded.data, updated_at = now()`,
    [id, JSON.stringify(data)]
  );
}

export async function pgGetExperiment(id: string): Promise<any | null> {
  const r = await pool!.query('select data from experiments where id = $1', [id]);
  return r.rows[0]?.data ?? null;
}

export async function pgListExperiments(): Promise<any[]> {
  const r = await pool!.query('select data from experiments order by created_at desc limit 1000');
  return r.rows.map((row) => row.data);
}

export async function pgDeleteExperiment(id: string): Promise<void> {
  await pool!.query('delete from game_results where experiment_id = $1', [id]);
  await pool!.query('delete from experiments where id = $1', [id]);
}

export async function pgSaveGameResult(id: string, data: any): Promise<void> {
  const endedAt = data?.endedAt ? new Date(data.endedAt) : new Date();
  await pool!.query(
    `insert into game_results (experiment_id, data, ended_at) values ($1, $2, $3)
     on conflict (experiment_id) do update set data = excluded.data, updated_at = now()`,
    [id, JSON.stringify(data), isNaN(endedAt.getTime()) ? new Date() : endedAt]
  );
}

export async function pgGetGameResult(id: string): Promise<any | null> {
  const r = await pool!.query('select data from game_results where experiment_id = $1', [id]);
  return r.rows[0]?.data ?? null;
}
