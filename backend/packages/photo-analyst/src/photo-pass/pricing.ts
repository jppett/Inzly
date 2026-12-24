import type { VisionUsage } from '../providers/types.js';

/**
 * List prices in USD per million tokens, for reporting what a run cost.
 *
 * A reporting aid, not a billing source: prices change, and the Console is the
 * authority. A model missing from this table reports as unpriced rather than
 * guessed at.
 */
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5-6': { input: 4, output: 20 },
};

const CACHE_READ_MULTIPLIER = 0.1;
const CACHE_WRITE_MULTIPLIER = 1.25;

export type UsageByModel = Record<string, VisionUsage>;

export interface CostReport {
  totalUsd: number;
  byModel: Array<{ model: string; usd: number | null; usage: VisionUsage }>;
  /** Models with no entry in the price table — their spend is not in totalUsd. */
  unpriced: string[];
}

export function estimateCost(usageByModel: UsageByModel): CostReport {
  const byModel: CostReport['byModel'] = [];
  const unpriced: string[] = [];
  let totalUsd = 0;

  for (const [model, usage] of Object.entries(usageByModel)) {
    const price = PRICES[model];
    if (!price) {
      unpriced.push(model);
      byModel.push({ model, usd: null, usage });
      continue;
    }
    const usd =
      (usage.inputTokens * price.input +
        usage.cacheReadTokens * price.input * CACHE_READ_MULTIPLIER +
        usage.cacheWriteTokens * price.input * CACHE_WRITE_MULTIPLIER +
        usage.outputTokens * price.output) /
      1_000_000;
    totalUsd += usd;
    byModel.push({ model, usd, usage });
  }

  return { totalUsd, byModel, unpriced };
}

export function addUsageFor(byModel: UsageByModel, model: string, delta?: VisionUsage): void {
  if (!delta) return;
  const total = (byModel[model] ??= {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  total.inputTokens += delta.inputTokens;
  total.outputTokens += delta.outputTokens;
  total.cacheReadTokens += delta.cacheReadTokens;
  total.cacheWriteTokens += delta.cacheWriteTokens;
}
