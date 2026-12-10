export const DEFAULT_MODEL = 'claude-haiku-5-5';

const ALIASES: Record<string, string> = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-opus-5-5',
};

/** Resolve a short alias (haiku, sonnet, opus) to a full model id. Full ids pass through. */
export function resolveModel(name: string | undefined): string {
  if (!name) return DEFAULT_MODEL;
  const key = name.trim().toLowerCase();
  return ALIASES[key] ?? name.trim();
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export function emptyUsage(): TokenUsage {
  return { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
}

export function addUsage(total: TokenUsage, u: Partial<Record<keyof TokenUsage, number | null>> | undefined): void {
  if (!u) return;
  total.input_tokens += u.input_tokens ?? 0;
  total.output_tokens += u.output_tokens ?? 0;
  total.cache_read_input_tokens += u.cache_read_input_tokens ?? 0;
  total.cache_creation_input_tokens += u.cache_creation_input_tokens ?? 0;
}

/** Approximate list prices in USD per million tokens (input, output). Used only for rough spend reports. */
const PRICES: Array<[RegExp, number, number]> = [
  [/haiku/, 1, 5],
  [/sonnet/, 3, 15],
  [/opus/, 5, 25],
];

/** Rough cost estimate in USD; cache reads at 0.1x and cache writes at 1.25x input price. */
export function estimateCostUSD(model: string, u: TokenUsage): number {
  const price = PRICES.find(([re]) => re.test(model)) ?? [/./, 3, 15];
  const [, inP, outP] = price;
  return (
    (u.input_tokens * inP +
      u.cache_read_input_tokens * inP * 0.1 +
      u.cache_creation_input_tokens * inP * 1.25 +
      u.output_tokens * outP) /
    1_000_000
  );
}
