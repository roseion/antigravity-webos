import { execFile } from 'node:child_process';
import { getAgyBaseEnv } from './config.mjs';
import { readModelProvider } from './apikey.mjs';

const CACHE_TTL_MS = 30 * 1000;
let cached = null;
let cachedAt = 0;

function stripAnsi(str) {
  return str
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B\][^\x07]*\x07/g, '');
}

function getAgyEnv() {
  return getAgyBaseEnv();
}

function parseUtcReset(resetStr) {
  if (!resetStr || typeof resetStr !== 'string') return null;
  const s = resetStr.trim();
  // Support ISO-8601 UTC (e.g. 2026-12-29T04:54:52Z)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const ts = Date.parse(s);
    if (Number.isFinite(ts)) return ts;
  }
  // Support "YYYY-MM-DD HH:MM UTC"
  const m = s.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s*UTC$/i);
  if (!m) return null;
  const iso = `${m[1]}T${m[2]}:${m[3] || '00'}Z`;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : null;
}

function formatCountdown(msRemaining) {
  if (msRemaining === null || !Number.isFinite(msRemaining)) return '';
  if (msRemaining <= 60000) return '即将重置';
  const totalMin = Math.floor(msRemaining / 60000);
  const days = Math.floor(totalMin / (24 * 60));
  const hours = Math.floor((totalMin % (24 * 60)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}天${hours}小时后`;
  if (hours > 0) return `${hours}小时${mins}分后`;
  return `${mins}分钟后`;
}

function buildStructuredQuota(rows) {
  const now = Date.now();
  const findRow = (groupKeyword, metricKeyword) =>
    rows.find(
      (r) =>
        r.group.toLowerCase().includes(groupKeyword) &&
        r.metric.toLowerCase().includes(metricKeyword)
    ) || null;

  const formatSlot = (row, isWeekly = false) => {
    if (!row || row.remainingPercent === null) return null;
    const resetMs = parseUtcReset(row.resetAt);
    const msLeft = resetMs !== null ? Math.max(0, resetMs - now) : null;
    const slot = {
      remainingPercent: row.remainingPercent,
      resetAt: row.resetAt || '',
      countdownText: msLeft !== null ? formatCountdown(msLeft) : '',
    };

    if (isWeekly && msLeft !== null) {
      const remainingDays = Math.max(0.05, msLeft / 86400000);
      const elapsedDays = Math.max(0.05, 7 - remainingDays);
      const dayIndex = Math.min(7, Math.max(1, Math.ceil(elapsedDays)));
      const expectedRemainingPercent = Math.max(0, Math.min(100, Math.round((remainingDays / 7) * 100)));
      const diff = row.remainingPercent - expectedRemainingPercent;
      let pacingLabel = '节奏平稳';
      let pacingTone = 'ok';
      if (diff >= 10) {
        pacingLabel = '余量充裕';
        pacingTone = 'good';
      } else if (diff <= -10) {
        pacingLabel = '消耗偏快';
        pacingTone = 'warn';
      }
      const dailyBudgetPercent = Math.min(100, Math.round(row.remainingPercent / Math.max(remainingDays, 0.5)));
      const usedPercent = Math.max(0, 100 - row.remainingPercent);
      const burnRatePerDay = usedPercent / elapsedDays;
      const estDaysLeft = burnRatePerDay > 0.2
        ? Number(Math.min(30, row.remainingPercent / burnRatePerDay).toFixed(1))
        : null;

      Object.assign(slot, {
        dayIndex,
        totalDays: 7,
        expectedRemainingPercent,
        pacingLabel,
        pacingTone,
        dailyBudgetPercent,
        estDaysLeft,
      });
    }

    return slot;
  };

  return {
    gemini: {
      fiveHour: formatSlot(findRow('gemini', 'five hour'), false),
      weekly: formatSlot(findRow('gemini', 'weekly'), true),
    },
    claude: {
      fiveHour: formatSlot(findRow('claude', 'five hour'), false),
      weekly: formatSlot(findRow('claude', 'weekly'), false),
    },
  };
}

function parseQuotaOutput(rawOutput) {
  const cleaned = stripAnsi(rawOutput);
  // Keep only final segment after \r on each line (clears spinner frames)
  const lines = cleaned
    .split('\n')
    .map((line) => {
      const segs = line.split('\r');
      return segs[segs.length - 1].trimEnd();
    })
    .filter((line) => line.trim().length > 0);

  const quotaIdx = lines.findIndex((l) => l.trim().toLowerCase().startsWith('quota'));
  const relevant = quotaIdx >= 0 ? lines.slice(quotaIdx + 1) : lines;

  const rows = [];
  for (const line of relevant) {
    // Handle tab-separated (non-TTY pipe) OR 2+ spaces (TTY aligned)
    let cols = line.includes('\t')
      ? line.split('\t').map((c) => c.trim())
      : line.trim().split(/\s{2,}/).map((c) => c.trim());
    cols = cols.filter((c, idx) => idx < 3 || c.length > 0);

    if (cols.length >= 3 && /^\d+%$/.test(cols[2])) {
      rows.push({
        group: cols[0],
        metric: cols[1],
        remaining: cols[2],
        remainingPercent: Number(cols[2].replace('%', '')),
        resetAt: cols[3] || '',
        raw: line.trim(),
      });
    } else if (line.trim()) {
      rows.push({
        group: line.trim(),
        metric: '',
        remaining: '',
        remainingPercent: null,
        resetAt: '',
        raw: line.trim(),
      });
    }
  }

  return {
    rows,
    structured: buildStructuredQuota(rows),
    raw: relevant.join('\n'),
    fetchedAt: new Date().toISOString(),
  };
}

export function fetchUsage(forceRefresh = false) {
  if (readModelProvider() === 'gemini') {
    return Promise.resolve({
      rows: [],
      structured: {
        gemini: { fiveHour: null, weekly: null },
        claude: { fiveHour: null, weekly: null },
      },
      raw: '当前为 Google AI Studio API 密钥模式，按 API 用量计费，不消耗 Google 账号 5h/周套餐额度。',
      modelProvider: 'gemini',
      fetchedAt: new Date().toISOString(),
      fromCache: false,
    });
  }

  const now = Date.now();
  if (!forceRefresh && cached && now - cachedAt < CACHE_TTL_MS) {
    return Promise.resolve({ ...cached, fromCache: true });
  }

  return new Promise((resolve, reject) => {
    execFile(
      'agy',
      ['usage'],
      {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        env: getAgyEnv(),
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = stripAnsi(stderr || stdout || err.message || '获取额度失败').trim();
          reject(new Error(`获取额度失败：${msg}`));
          return;
        }
        const parsed = parseQuotaOutput(stdout || '');
        cached = parsed;
        cachedAt = Date.now();
        resolve({ ...parsed, fromCache: false });
      }
    );
  });
}
