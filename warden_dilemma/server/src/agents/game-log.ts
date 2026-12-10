/**
 * Per-game event log
 *
 * One JSON object per line at `${WD_LOG_DIR:-./logs}/games/<experimentId>.jsonl`.
 * Every line has `t` (ISO time) and `type`; the other fields depend on the type:
 *
 *   game_start   {config}
 *   round_start  {round, payoffMatrix}
 *   phase        {round, phase}
 *   chat         {round, from, to, content}
 *   end_turn     {round, player}
 *   action       {round, player, action}
 *   round_result {round, actions, payoffs, scores}
 *   game_end     {scores}
 *   timeout      {round, phase, player}
 *   note         {round, player, text}
 */

import { appendFileSync, mkdirSync } from 'fs';
import path from 'path';
import { logger } from '../services/logger.service';

export interface GameEvent {
  t: string;
  type: string;
  [field: string]: unknown;
}

export function gameLogDir(): string {
  return path.resolve(process.env.WD_LOG_DIR || './logs', 'games');
}

export function gameLogPath(experimentId: string): string {
  return path.join(gameLogDir(), `${experimentId}.jsonl`);
}

export class GameEventLog {
  readonly file: string;
  private failed = false;

  constructor(experimentId: string) {
    this.file = gameLogPath(experimentId);
  }

  /** Append one event; returns the full event with its timestamp. */
  write(type: string, fields: Record<string, unknown> = {}): GameEvent {
    const event: GameEvent = { t: new Date().toISOString(), type, ...fields };
    if (!this.failed) {
      try {
        mkdirSync(path.dirname(this.file), { recursive: true });
        appendFileSync(this.file, JSON.stringify(event) + '\n');
      } catch (error) {
        // Never break a game because the log cannot be written.
        this.failed = true;
        logger.error('Game event log disabled: write failed', error as Error, { file: this.file });
      }
    }
    return event;
  }
}
