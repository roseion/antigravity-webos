import fs from 'node:fs';
import path from 'node:path';
import { HOME_DIR } from './config.mjs';

const SECRETS_FILE =
  process.env.WEBOS_SECRETS_FILE || path.join(HOME_DIR, '.config', 'agent-secrets.env');
const SETTINGS_FILE =
  process.env.WEBOS_AGY_SETTINGS_FILE || path.join(HOME_DIR, '.gemini', 'antigravity-cli', 'settings.json');

function stripQuotes(val) {
  const s = val.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1);
  }
  return s;
}

export function maskApiKey(key) {
  if (!key || typeof key !== 'string') return '';
  if (key.length <= 10) return '••••••';
  return `${key.slice(0, 4)}••••••${key.slice(-4)}`;
}

export function readGeminiApiKey() {
  try {
    if (!fs.existsSync(SECRETS_FILE)) return '';
    const raw = fs.readFileSync(SECRETS_FILE, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?GEMINI_API_KEY\s*=\s*(.+?)\s*$/);
      if (m) {
        return stripQuotes(m[1]);
      }
    }
    return '';
  } catch {
    return '';
  }
}

function writeSecretsLines(lines) {
  const dir = path.dirname(SECRETS_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const content = lines.join('\n').replace(/\n*$/, '\n');
  const tmp = `${SECRETS_FILE}.webos.tmp.${process.pid}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    // best effort
  }
  fs.renameSync(tmp, SECRETS_FILE);
  try {
    fs.chmodSync(SECRETS_FILE, 0o600);
  } catch {
    // best effort
  }
}

export function saveGeminiApiKey(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) {
    const err = new Error('API 密钥不能为空。');
    err.statusCode = 400;
    throw err;
  }
  if (key.length < 16 || key.length > 256 || /[\s'"`\\]/.test(key)) {
    const err = new Error('API 密钥格式无效（长度需在 16～256 之间且不能包含空格或引号）。');
    err.statusCode = 400;
    throw err;
  }

  let lines = [];
  if (fs.existsSync(SECRETS_FILE)) {
    lines = fs.readFileSync(SECRETS_FILE, 'utf8').split(/\r?\n/);
  }

  let replaced = false;
  const nextLines = lines.map((line) => {
    if (/^\s*(?:export\s+)?GEMINI_API_KEY\s*=/.test(line)) {
      replaced = true;
      return `GEMINI_API_KEY=${key}`;
    }
    return line;
  });

  if (!replaced) {
    while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
      nextLines.pop();
    }
    nextLines.push(`GEMINI_API_KEY=${key}`);
  }

  writeSecretsLines(nextLines);
  return {
    configured: true,
    masked: maskApiKey(key),
  };
}

export function clearGeminiApiKey() {
  if (fs.existsSync(SECRETS_FILE)) {
    const lines = fs
      .readFileSync(SECRETS_FILE, 'utf8')
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:export\s+)?GEMINI_API_KEY\s*=/.test(line));
    writeSecretsLines(lines);
  }
  // Ensure provider is safely reset back to account mode when key is cleared
  setModelProvider('account');
  return {
    configured: false,
    masked: '',
    provider: 'account',
  };
}

export function readModelProvider() {
  try {
    if (!fs.existsSync(SETTINGS_FILE)) return 'account';
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return parsed?.modelProvider === 'gemini' ? 'gemini' : 'account';
  } catch {
    return 'account';
  }
}

export function setModelProvider(mode) {
  if (mode !== 'account' && mode !== 'gemini') {
    const err = new Error('不支持的模式，仅支持 account 或 gemini。');
    err.statusCode = 400;
    throw err;
  }

  if (mode === 'gemini' && !readGeminiApiKey()) {
    const err = new Error('请先保存你的 Google AI Studio API 密钥，再切换为 API 密钥模式。');
    err.statusCode = 400;
    throw err;
  }

  let existing = {};
  if (fs.existsSync(SETTINGS_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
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

  existing.modelProvider = mode === 'gemini' ? 'gemini' : '';

  const tmp = `${SETTINGS_FILE}.webos.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(existing, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    // best effort
  }
  fs.renameSync(tmp, SETTINGS_FILE);
  try {
    fs.chmodSync(SETTINGS_FILE, 0o600);
  } catch {
    // best effort
  }

  return mode;
}

export function getApiKeyStatus() {
  const key = readGeminiApiKey();
  const provider = readModelProvider();
  return {
    configured: Boolean(key),
    masked: maskApiKey(key),
    provider,
  };
}

export function applyProviderEnv(baseEnv) {
  const env = { ...baseEnv };
  const provider = readModelProvider();
  const key = readGeminiApiKey();
  if (provider === 'gemini' && key) {
    env.GEMINI_API_KEY = key;
  } else {
    delete env.GEMINI_API_KEY;
  }
  return env;
}
