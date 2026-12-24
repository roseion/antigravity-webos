import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';

const STATS_FILE = path.join(DATA_DIR, 'sessions-stats.json');
const MAX_RECENT_TURNS = 20;

// Reference API pricing (USD per 1M tokens) for estimation display
const MODEL_PRICING = [
  { match: 'claude-opus', input: 15.0, cached: 1.5, output: 75.0 },
  { match: 'claude-sonnet', input: 3.0, cached: 0.3, output: 15.0 },
  { match: 'neon', input: 1.25, cached: 0.125, output: 10.0 },
  { match: 'carbon', input: 1.0, cached: 0.1, output: 8.0 },
  { match: 'helium', input: 0.3, cached: 0.03, output: 2.5 },
  { match: 'hydrogen', input: 0.3, cached: 0.03, output: 2.5 },
];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function readAllStats() {
  try {
    if (!fs.existsSync(STATS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllStats(all) {
  ensureDataDir();
  fs.writeFileSync(STATS_FILE, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(STATS_FILE, 0o600);
  } catch {
    // best effort
  }
}

function getPricing(modelName) {
  const lower = String(modelName || '').toLowerCase();
  for (const p of MODEL_PRICING) {
    if (lower.includes(p.match)) return p;
  }
  return { input: 1.25, cached: 0.125, output: 10.0 };
}

function pickNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  return null;
}

export function extractUsageFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [
    payload._meta?.antigravity?.turnUsage,
    payload._meta?.antigravity?.usage,
    payload._meta?.turnUsage,
    payload._meta?.usage,
    payload.turnUsage,
    payload.usage,
    payload,
  ].filter((c) => c && typeof c === 'object');

  for (const src of candidates) {
    const inputTokens = pickNumber(src, [
      'inputTokens',
      'input_tokens',
      'promptTokens',
      'prompt_tokens',
      'promptTokenCount',
    ]);
    const outputTokens = pickNumber(src, [
      'outputTokens',
      'output_tokens',
      'completionTokens',
      'completion_tokens',
      'candidatesTokenCount',
    ]);
    const cachedTokens = pickNumber(src, [
      'cachedTokens',
      'cached_tokens',
      'cacheReadTokens',
      'cache_read_tokens',
      'cachedInputTokens',
      'cachedContentTokenCount',
      'cacheReadInputTokens',
    ]);
    const thoughtTokens = pickNumber(src, [
      'thoughtTokens',
      'thought_tokens',
      'thinkingTokens',
      'thinking_tokens',
      'thoughtsTokenCount',
    ]);
    const totalTokens = pickNumber(src, ['totalTokens', 'total_tokens', 'totalTokenCount']);
    const costUsd = pickNumber(src, ['costUsd', 'cost_usd', 'estimatedCostUsd']);

    if (inputTokens !== null || outputTokens !== null || totalTokens !== null) {
      const inp = inputTokens ?? 0;
      const out = (outputTokens ?? 0) + (thoughtTokens ?? 0);
      const cached = cachedTokens ?? 0;
      const tot = totalTokens ?? inp + out;
      return {
        inputTokens: inp,
        cachedTokens: Math.min(cached, inp || cached),
        outputTokens: out,
        totalTokens: tot,
        costUsd,
        estimated: false,
      };
    }
  }
  return null;
}

function emptyRecord() {
  return {
    totalInputTokens: 0,
    totalCachedTokens: 0,
    totalOutputTokens: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    modelTimeMs: 0,
    toolTimeMs: 0,
    ttftSumMs: 0,
    ttftCount: 0,
    lastTtftMs: 0,
    lastOutputTokens: 0,
    peakTokPerSec: 0,
    lastTokPerSec: 0,
    recentTurns: [],
  };
}

export function getStoredSessionStats(sessionId) {
  const all = readAllStats();
  return all[sessionId] || null;
}

export function deleteSessionStats(sessionId) {
  const all = readAllStats();
  if (all[sessionId]) {
    delete all[sessionId];
    writeAllStats(all);
  }
}

export function recordTurnStats(sessionId, {
  model = '',
  usage = null,
  outputChars = 0,
  modelTimeMs = 0,
  toolTimeMs = 0,
  ttftMs = 0,
}) {
  if (!sessionId) return null;
  const all = readAllStats();
  const rec = { ...emptyRecord(), ...(all[sessionId] || {}) };
  if (!Array.isArray(rec.recentTurns)) rec.recentTurns = [];

  const parsed = usage || {
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: Math.max(1, Math.round(outputChars / 2.2)),
    totalTokens: Math.max(1, Math.round(outputChars / 2.2)),
    costUsd: null,
    estimated: true,
  };

  const outTokens = parsed.outputTokens > 0 ? parsed.outputTokens : Math.max(1, Math.round(outputChars / 2.2));
  const inpTokens = parsed.inputTokens || 0;
  const cachedTokens = parsed.cachedTokens || 0;
  const totalTokens = parsed.totalTokens || inpTokens + outTokens;

  const pricing = getPricing(model);
  const nonCachedInp = Math.max(0, inpTokens - cachedTokens);
  const turnCost =
    parsed.costUsd !== null && parsed.costUsd !== undefined
      ? parsed.costUsd
      : (nonCachedInp * pricing.input + cachedTokens * pricing.cached + outTokens * pricing.output) / 1_000_000;

  // Generation duration excludes TTFT and tool execution time when possible
  const genMs = Math.max(200, modelTimeMs - Math.min(ttftMs, modelTimeMs * 0.8));
  const tokPerSec = Number(((outTokens / genMs) * 1000).toFixed(1));
  const cacheHitPct = inpTokens > 0 ? Math.round((cachedTokens / inpTokens) * 100) : null;

  rec.totalInputTokens += inpTokens;
  rec.totalCachedTokens += cachedTokens;
  rec.totalOutputTokens += outTokens;
  rec.totalTokens += totalTokens;
  rec.totalCostUsd = Number((rec.totalCostUsd + turnCost).toFixed(6));
  rec.modelTimeMs += Math.max(0, Math.round(modelTimeMs));
  rec.toolTimeMs += Math.max(0, Math.round(toolTimeMs));

  if (ttftMs > 0) {
    rec.ttftSumMs += Math.round(ttftMs);
    rec.ttftCount += 1;
    rec.lastTtftMs = Math.round(ttftMs);
  }
  rec.lastOutputTokens = outTokens;
  rec.lastTokPerSec = tokPerSec;
  if (tokPerSec > rec.peakTokPerSec) {
    rec.peakTokPerSec = tokPerSec;
  }

  rec.recentTurns.push({
    ts: new Date().toISOString(),
    tokPerSec,
    cacheHitPct,
    outputTokens: outTokens,
    ttftMs: Math.round(ttftMs),
    model: String(model || ''),
    estimated: Boolean(parsed.estimated),
  });
  if (rec.recentTurns.length > MAX_RECENT_TURNS) {
    rec.recentTurns = rec.recentTurns.slice(-MAX_RECENT_TURNS);
  }

  all[sessionId] = rec;
  writeAllStats(all);
  return rec;
}

export function buildSessionStatsView(entry, tier = null) {
  if (!entry) return null;
  const messages = Array.isArray(entry.messages) ? entry.messages : [];
  let turns = 0;
  let steps = 0;
  for (const m of messages) {
    if (m.role === 'user') {
      turns += 1;
    } else if (m.role === 'assistant') {
      const parts = Array.isArray(m.parts) ? m.parts : [];
      steps += Math.max(1, parts.length);
    }
  }

  const modelOpt = (entry.configOptions || []).find((o) => o.id === 'model');
  const actualModel = modelOpt?.currentValue || entry.models?.currentModelId || '—';

  const rec = getStoredSessionStats(entry.sessionId) || emptyRecord();
  const speeds = (rec.recentTurns || []).map((t) => t.tokPerSec).filter((v) => typeof v === 'number' && v > 0);
  const avgTokPerSec = speeds.length
    ? Number((speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(1))
    : 0;
  const cacheHitPct =
    rec.totalInputTokens > 0
      ? Math.round((rec.totalCachedTokens / rec.totalInputTokens) * 100)
      : null;
  const avgTtftMs = rec.ttftCount > 0 ? Math.round(rec.ttftSumMs / rec.ttftCount) : 0;

  return {
    sessionId: entry.sessionId,
    turns,
    steps,
    actualModel,
    tierName: tier?.name || '',
    running: Boolean(entry.running),
    totalTokens: rec.totalTokens || 0,
    totalInputTokens: rec.totalInputTokens || 0,
    totalCachedTokens: rec.totalCachedTokens || 0,
    totalOutputTokens: rec.totalOutputTokens || 0,
    totalCostUsd: Number((rec.totalCostUsd || 0).toFixed(4)),
    avgTokPerSec,
    peakTokPerSec: rec.peakTokPerSec || 0,
    lastTokPerSec: rec.lastTokPerSec || 0,
    cacheHitPct,
    modelTimeMs: rec.modelTimeMs || 0,
    toolTimeMs: rec.toolTimeMs || 0,
    lastTtftMs: rec.lastTtftMs || 0,
    avgTtftMs,
    lastOutputTokens: rec.lastOutputTokens || 0,
    recentTurns: rec.recentTurns || [],
  };
}
