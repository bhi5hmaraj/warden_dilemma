import { describe, expect, it, vi } from 'vitest';
import { newDb } from 'pg-mem';

// Run the real storage SQL against an in-memory Postgres.
const db = newDb();
vi.mock('pg', () => db.adapters.createPg());

describe('postgres storage', () => {
  it('stores, updates, lists and deletes experiments and results', async () => {
    const pg = await import('../src/services/postgres.service');
    expect(await pg.initializePostgres('postgres://u:p@localhost:5432/db')).toBe(true);

    await pg.pgSaveExperiment('e1', { id: 'e1', status: 'SETUP' });
    await pg.pgSaveExperiment('e1', { id: 'e1', status: 'COMPLETED' });
    await pg.pgSaveExperiment('e2', { id: 'e2', status: 'SETUP' });
    expect(await pg.pgGetExperiment('e1')).toEqual({ id: 'e1', status: 'COMPLETED' });
    expect((await pg.pgListExperiments()).length).toBe(2);

    await pg.pgSaveGameResult('e1', { endedAt: Date.now(), finalScores: { p: 3 } });
    await pg.pgSaveGameResult('e1', { endedAt: Date.now(), finalScores: { p: 3 }, promises: { byPlayer: {} } });
    expect((await pg.pgGetGameResult('e1')).promises).toBeDefined();

    await pg.pgDeleteExperiment('e1');
    expect(await pg.pgGetExperiment('e1')).toBeNull();
    expect(await pg.pgGetGameResult('e1')).toBeNull();
    expect(await pg.pgGetExperiment('nope')).toBeNull();
  });
});
