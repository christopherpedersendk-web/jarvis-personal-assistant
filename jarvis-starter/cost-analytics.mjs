// Zero-dependency provider token cost & prompt-cache analytics (USD & DKK).
// Uses ProviderControl ledger entries (inputTokens, cachedInputTokens, outputTokens, model).

const DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Copenhagen',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Indicative list pricing in USD per 1M tokens (input / cachedInput / output).
// Local Ollama models are always 0 USD. Unknown models are tracked as unpriced.
export const MODEL_PRICING_USD_PER_1M = Object.freeze([
  { match: /^ollama:/i, input: 0, cachedInput: 0, output: 0, local: true },
  { match: /gpt-4\.1-mini|gpt-4o-mini/i, input: 0.40, cachedInput: 0.10, output: 1.60 },
  { match: /gpt-4\.1\b|gpt-4o\b/i, input: 2.00, cachedInput: 0.50, output: 8.00 },
  { match: /gpt-6\.1-sol|gpt-5/i, input: 2.50, cachedInput: 0.625, output: 10.00 },
  { match: /gpt-6\.1-pro|o3|o1/i, input: 10.00, cachedInput: 2.50, output: 40.00 },
  { match: /claude-.*haiku/i, input: 0.80, cachedInput: 0.08, output: 4.00 },
  { match: /claude-.*sonnet/i, input: 3.00, cachedInput: 0.30, output: 15.00 },
  { match: /claude-.*opus/i, input: 15.00, cachedInput: 1.50, output: 75.00 },
  { match: /gemini-.*flash/i, input: 0.15, cachedInput: 0.0375, output: 0.60 },
  { match: /gemini-.*pro/i, input: 1.25, cachedInput: 0.3125, output: 10.00 },
]);

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

export function lookupModelPricing(model) {
  const raw = String(model || '').trim();
  if (!raw) return null;
  for (const row of MODEL_PRICING_USD_PER_1M) {
    if (row.match.test(raw)) return row;
  }
  return null;
}

export function estimateEntryCostUsd(entry) {
  const pricing = lookupModelPricing(entry?.model);
  if (!pricing) return { priced: false, costUsd: 0, savedUsd: 0, local: false };
  const input = Number.isFinite(entry?.inputTokens) && entry.inputTokens > 0 ? entry.inputTokens : 0;
  const cached = Number.isFinite(entry?.cachedInputTokens) && entry.cachedInputTokens > 0
    ? Math.min(input, entry.cachedInputTokens)
    : 0;
  const uncached = Math.max(0, input - cached);
  const output = Number.isFinite(entry?.outputTokens) && entry.outputTokens > 0 ? entry.outputTokens : 0;

  const costUsd = ((uncached * pricing.input) + (cached * pricing.cachedInput) + (output * pricing.output)) / 1_000_000;
  const savedUsd = (cached * Math.max(0, pricing.input - pricing.cachedInput)) / 1_000_000;
  return {
    priced: true,
    local: Boolean(pricing.local),
    costUsd: round4(costUsd),
    savedUsd: round4(savedUsd),
  };
}

export function summarizeProviderCosts(entries = [], { now = new Date(), usdToDkk = Number(process.env.ASTINUS_USD_TO_DKK) || 7.0 } = {}) {
  const rate = Number.isFinite(usdToDkk) && usdToDkk > 0 ? usdToDkk : 7.0;
  const todayStr = DAY_FMT.format(now);
  const cutoffStr = DAY_FMT.format(new Date(now.getTime() - 30 * 86400000));

  const emptyBucket = () => ({
    calls: 0,
    pricedCalls: 0,
    unpricedCalls: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    cacheHitPct: null,
    costUsd: 0,
    costDkk: 0,
    savedUsd: 0,
    savedDkk: 0,
  });

  const today = emptyBucket();
  const last30Days = emptyBucket();
  const byModelMap = new Map();

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue;
    const entryDay = String(entry.day || '');
    if (entryDay < cutoffStr) continue;

    const est = estimateEntryCostUsd(entry);
    const input = Number.isFinite(entry.inputTokens) && entry.inputTokens > 0 ? entry.inputTokens : 0;
    const cached = Number.isFinite(entry.cachedInputTokens) && entry.cachedInputTokens > 0 ? Math.min(input, entry.cachedInputTokens) : 0;
    const output = Number.isFinite(entry.outputTokens) && entry.outputTokens > 0 ? entry.outputTokens : 0;

    const add = bucket => {
      bucket.calls += 1;
      if (est.priced) bucket.pricedCalls += 1;
      else bucket.unpricedCalls += 1;
      bucket.inputTokens += input;
      bucket.cachedInputTokens += cached;
      bucket.outputTokens += output;
      bucket.costUsd += est.costUsd;
      bucket.savedUsd += est.savedUsd;
    };

    add(last30Days);
    if (entryDay === todayStr) add(today);

    const modelKey = String(entry.model || 'ukendt').slice(0, 80);
    if (!byModelMap.has(modelKey)) {
      byModelMap.set(modelKey, { model: modelKey, calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: 0, costDkk: 0 });
    }
    const row = byModelMap.get(modelKey);
    row.calls += 1;
    row.inputTokens += input;
    row.cachedInputTokens += cached;
    row.outputTokens += output;
    row.costUsd += est.costUsd;
  }

  const finalize = bucket => {
    bucket.cacheHitPct = bucket.inputTokens > 0 ? Math.round((bucket.cachedInputTokens / bucket.inputTokens) * 100) : null;
    bucket.costUsd = round4(bucket.costUsd);
    bucket.costDkk = round2(bucket.costUsd * rate);
    bucket.savedUsd = round4(bucket.savedUsd);
    bucket.savedDkk = round2(bucket.savedUsd * rate);
  };
  finalize(today);
  finalize(last30Days);

  const byModel = [...byModelMap.values()]
    .map(row => ({
      ...row,
      costUsd: round4(row.costUsd),
      costDkk: round2(row.costUsd * rate),
      cacheHitPct: row.inputTokens > 0 ? Math.round((row.cachedInputTokens / row.inputTokens) * 100) : null,
    }))
    .sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls)
    .slice(0, 12);

  return {
    day: todayStr,
    usdToDkk: rate,
    indicative: true,
    today,
    last30Days,
    byModel,
  };
}
