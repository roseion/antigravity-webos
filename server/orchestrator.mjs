import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, HOME_DIR, getAgyBaseEnv } from './config.mjs';
import { applyProviderEnv } from './apikey.mjs';

const PREFS_FILE = path.join(DATA_DIR, 'prefs.json');

const SETTINGS_FILE =
  process.env.WEBOS_AGY_SETTINGS_FILE || path.join(HOME_DIR, '.gemini', 'antigravity-cli', 'settings.json');
const MODELS_CACHE_TTL_MS = 60 * 1000;

let modelsCache = null;
let modelsCachedAt = 0;

function stripAnsi(str) {
  return String(str || '')
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B\][^\x07]*\x07/g, '');
}

function getAgyEnv() {
  return applyProviderEnv(getAgyBaseEnv());
}

export function clearModelsCache() {
  modelsCache = null;
  modelsCachedAt = 0;
}

export function listAvailableModels(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && modelsCache && now - modelsCachedAt < MODELS_CACHE_TTL_MS) {
    return Promise.resolve(modelsCache);
  }

  return new Promise((resolve, reject) => {
    execFile(
      'agy',
      ['models'],
      { timeout: 15000, maxBuffer: 512 * 1024, env: getAgyEnv() },
      (err, stdout, stderr) => {
        if (err) {
          const msg = stripAnsi(stderr || stdout || err.message || '获取模型列表失败').trim();
          reject(new Error(`获取模型列表失败：${msg}`));
          return;
        }
        const cleaned = stripAnsi(stdout || '');
        const lines = cleaned
          .split('\n')
          .map((l) => {
            const segs = l.split('\r');
            return segs[segs.length - 1].trim();
          })
          .filter(Boolean);

        const models = [];
        for (const line of lines) {
          if (line.toLowerCase().startsWith('fetching ')) continue;
          const cols = line.includes('\t')
            ? line.split('\t').map((c) => c.trim())
            : line.split(/\s{2,}/).map((c) => c.trim());
          if (cols.length >= 2 && cols[0] && cols[1] && !cols[0].includes(' ')) {
            models.push({
              id: cols[0],
              name: cols[1],
              isOrchestrator: cols[0].toLowerCase().includes('orchestrator'),
            });
          }
        }

        modelsCache = models;
        modelsCachedAt = Date.now();
        resolve(models);
      }
    );
  });
}

export function readOrchestratorConfig() {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) {
      return { planner: '', executor: '' };
    }
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const orch = parsed?.orchestrator;
    if (!orch || typeof orch !== 'object') {
      return { planner: '', executor: '' };
    }
    return {
      planner: typeof orch.planner === 'string' ? orch.planner : '',
      executor: typeof orch.executor === 'string' ? orch.executor : '',
    };
  } catch (err) {
    throw new Error(`无法读取 CLI 配置文件：${err.message}`);
  }
}

export function readWebosPrefs() {
  try {
    if (!fs.existsSync(PREFS_FILE)) {
      return { defaultNewChatOrchestrator: false };
    }
    const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8'));
    return {
      defaultNewChatOrchestrator: Boolean(parsed?.defaultNewChatOrchestrator),
    };
  } catch {
    return { defaultNewChatOrchestrator: false };
  }
}

export function saveWebosPrefs(patch = {}) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  const cur = readWebosPrefs();
  const next = {
    ...cur,
    ...(patch.defaultNewChatOrchestrator !== undefined
      ? { defaultNewChatOrchestrator: Boolean(patch.defaultNewChatOrchestrator) }
      : {}),
  };
  fs.writeFileSync(PREFS_FILE, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(PREFS_FILE, 0o600);
  } catch {
    // best effort
  }
  return next;
}

export async function getOrchestratorView(forceRefresh = false) {
  const [models, orchestrator] = await Promise.all([
    listAvailableModels(forceRefresh),
    Promise.resolve(readOrchestratorConfig()),
  ]);
  const prefs = readWebosPrefs();

  return {
    orchestrator,
    defaultNewChatOrchestrator: prefs.defaultNewChatOrchestrator,
    roleModels: models.filter((m) => !m.isOrchestrator),
    orchestratorModels: models.filter((m) => m.isOrchestrator),
  };
}

export async function saveOrchestratorConfig({ planner, executor }) {
  const models = await listAvailableModels(false);
  const validRoleIds = new Set(models.filter((m) => !m.isOrchestrator).map((m) => m.id));
  const validRoleNames = new Set(models.filter((m) => !m.isOrchestrator).map((m) => m.name));

  const cleanPlanner = typeof planner === 'string' ? planner.trim() : '';
  const cleanExecutor = typeof executor === 'string' ? executor.trim() : '';

  const isValidValue = (val) => val === '' || validRoleIds.has(val) || validRoleNames.has(val);
  if (!isValidValue(cleanPlanner)) {
    const err = new Error('所选规划模型不在可用模型列表中。');
    err.statusCode = 400;
    throw err;
  }
  if (!isValidValue(cleanExecutor)) {
    const err = new Error('所选执行模型不在可用模型列表中。');
    err.statusCode = 400;
    throw err;
  }

  let existing = {};
  if (fs.existsSync(SETTINGS_FILE)) {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('CLI 配置文件格式异常，为安全起见已取消写入。');
    }
    existing = parsed;
  } else {
    const dir = path.dirname(SETTINGS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  existing.orchestrator = {
    planner: cleanPlanner,
    executor: cleanExecutor,
  };

  const tmpFile = `${SETTINGS_FILE}.webos.tmp.${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(existing, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(tmpFile, 0o600);
  } catch {
    // best effort
  }
  fs.renameSync(tmpFile, SETTINGS_FILE);
  try {
    fs.chmodSync(SETTINGS_FILE, 0o600);
  } catch {
    // best effort
  }

  return {
    planner: cleanPlanner,
    executor: cleanExecutor,
  };
}
