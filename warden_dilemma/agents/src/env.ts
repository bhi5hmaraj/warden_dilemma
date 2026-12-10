import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Load selected keys from ~/.env (and ./.env) into process.env when they are
 * not set already. Values are never printed.
 */
export function loadEnvKeys(keys: string[] = ['ANTHROPIC_API_KEY']): void {
  const files = [join(process.cwd(), '.env'), join(homedir(), '.env')];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const raw of text.split('\n')) {
      const line = raw.trim().replace(/^export\s+/, '');
      const eq = line.indexOf('=');
      if (eq <= 0 || line.startsWith('#')) continue;
      const key = line.slice(0, eq).trim();
      if (!keys.includes(key) || process.env[key]) continue;
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (value) process.env[key] = value;
    }
  }
}
