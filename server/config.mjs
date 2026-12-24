import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const HOME_DIR = os.homedir();

// Load optional .env file from PROJECT_ROOT without overriding existing process.env
function loadDotEnv() {
  const envPath = path.join(PROJECT_ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
      ) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env
  }
}

loadDotEnv();

export const HOST = process.env.WEBOS_HOST || '127.0.0.1';
export const PORT = Number(process.env.WEBOS_PORT || 8800);
export const WORKSPACE_ROOT = path.resolve(
  process.env.WEBOS_WORKSPACE_DIR || path.join(HOME_DIR, 'workspace')
);
export const UPLOADS_DIR = path.resolve(
  process.env.WEBOS_UPLOADS_DIR || path.join(HOME_DIR, 'uploads')
);
export const EXPORTS_DIR = path.resolve(
  process.env.WEBOS_EXPORTS_DIR || path.join(HOME_DIR, 'exports')
);
export const GDRIVE_DIR = process.env.WEBOS_GDRIVE_DIR
  ? path.resolve(process.env.WEBOS_GDRIVE_DIR)
  : '';
export const UPLOAD_PROXY_URL = (process.env.WEBOS_UPLOAD_PROXY_URL || '').trim().replace(/\/+$/, '');
export const EXPORTS_PUBLIC_URL = (process.env.WEBOS_EXPORTS_PUBLIC_URL || '').trim();
export const MONITOR_SERVICES = (process.env.WEBOS_MONITOR_SERVICES || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

export const DATA_DIR = path.resolve(
  process.env.WEBOS_DATA_DIR || path.join(PROJECT_ROOT, 'data')
);
export const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
export const DEFAULT_CWD = WORKSPACE_ROOT;
export const PROTECTED_PROJECT_NAME = path.basename(PROJECT_ROOT);

export const ALLOWED_ROOTS = [WORKSPACE_ROOT, UPLOADS_DIR, EXPORTS_DIR];

export function getAgyBaseEnv() {
  const currentPath = process.env.PATH || '/usr/local/bin:/usr/bin:/bin';
  const extraPaths = [
    path.join(HOME_DIR, '.local', 'bin'),
    path.join(HOME_DIR, '.npm-global', 'bin'),
  ];
  const parts = currentPath.split(':');
  for (const p of extraPaths) {
    if (!parts.includes(p)) parts.unshift(p);
  }
  return { ...process.env, PATH: parts.join(':') };
}

function safeRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

function getAllowedRealRoots() {
  const roots = new Set();
  for (const r of ALLOWED_ROOTS) {
    roots.add(path.resolve(r));
    const real = safeRealpath(r);
    if (real) roots.add(real);
  }
  return [...roots];
}

function isInsideRoot(candidate, root) {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * Check whether targetPath is an existing directory contained inside one of the allowed roots.
 * Returns the normalized absolute path if allowed, or null otherwise.
 */
export function resolveAllowedCwd(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return null;
  const resolved = path.resolve(targetPath);
  const real = safeRealpath(resolved);
  if (!real) return null;

  let stat;
  try {
    stat = fs.statSync(real);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  const allowedRoots = getAllowedRealRoots();
  const ok = allowedRoots.some((root) => isInsideRoot(real, root));
  if (!ok) return null;

  const displayAllowed = ALLOWED_ROOTS.some((root) => isInsideRoot(resolved, root));
  return displayAllowed ? resolved : real;
}

export function isAllowedCwd(targetPath) {
  return resolveAllowedCwd(targetPath) !== null;
}

export function hasGdriveMount() {
  if (!GDRIVE_DIR) return false;
  try {
    return fs.statSync(GDRIVE_DIR).isDirectory();
  } catch {
    return false;
  }
}

export function getPublicUiConfig() {
  const gdriveAvailable = hasGdriveMount();
  return {
    homeDir: HOME_DIR,
    workspaceRoot: WORKSPACE_ROOT,
    uploadsDir: UPLOADS_DIR,
    exportsDir: EXPORTS_DIR,
    hasGdrive: gdriveAvailable,
    gdriveDir: gdriveAvailable ? GDRIVE_DIR : '',
    exportsPublicUrl: EXPORTS_PUBLIC_URL,
    uploadMode: UPLOAD_PROXY_URL ? 'proxy' : 'builtin',
    projectDir: PROJECT_ROOT,
    projectName: PROTECTED_PROJECT_NAME,
  };
}

export function listWorkspaces() {
  // Ensure main workspace root exists
  if (!fs.existsSync(WORKSPACE_ROOT)) {
    try {
      fs.mkdirSync(WORKSPACE_ROOT, { recursive: true, mode: 0o755 });
    } catch {
      // ignore
    }
  }

  const workspaces = [
    {
      path: WORKSPACE_ROOT,
      label: `主工作区 (${path.basename(WORKSPACE_ROOT)})`,
      group: 'core',
    },
  ];

  try {
    const entries = fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true });
    const subdirs = entries
      .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map((entry) => {
        const full = path.join(WORKSPACE_ROOT, entry.name);
        return { name: entry.name, full };
      })
      .filter(({ full }) => {
        try {
          return fs.statSync(full).isDirectory();
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

    for (const { name, full } of subdirs) {
      workspaces.push({
        path: full,
        label: `项目 · ${name}`,
        group: 'project',
      });
    }
  } catch {
    // Ignore read errors
  }

  if (isAllowedCwd(UPLOADS_DIR)) {
    workspaces.push({
      path: UPLOADS_DIR,
      label: '上传目录 (uploads)',
      group: 'shared',
    });
  }

  if (isAllowedCwd(EXPORTS_DIR)) {
    workspaces.push({
      path: EXPORTS_DIR,
      label: '交付目录 (exports)',
      group: 'shared',
    });
  }

  return {
    defaultCwd: DEFAULT_CWD,
    workspaces,
    uiConfig: getPublicUiConfig(),
  };
}

const INVALID_PROJECT_CHARS_RE = /[/\\:*?"<>|\r\n\0]/;

export function createProject(rawName) {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) {
    const err = new Error('项目名称不能为空。');
    err.statusCode = 400;
    throw err;
  }
  if (name.length > 64) {
    const err = new Error('项目名称不能超过 64 个字符。');
    err.statusCode = 400;
    throw err;
  }
  if (name === '.' || name === '..' || name.startsWith('.') || INVALID_PROJECT_CHARS_RE.test(name)) {
    const err = new Error('项目名称不能以点开头，也不能包含 / \\ : * ? " < > | 等特殊字符。');
    err.statusCode = 400;
    throw err;
  }

  const dest = path.resolve(WORKSPACE_ROOT, name);
  if (path.dirname(dest) !== WORKSPACE_ROOT) {
    const err = new Error('非法的项目路径。');
    err.statusCode = 400;
    throw err;
  }

  if (fs.existsSync(dest)) {
    const err = new Error(`项目「${name}」已存在，请换一个名称。`);
    err.statusCode = 409;
    throw err;
  }

  fs.mkdirSync(dest, { mode: 0o755 });
  return {
    name,
    path: dest,
    label: `项目 · ${name}`,
    group: 'project',
  };
}

export function deleteProject(rawName, force = false) {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name || name === '.' || name === '..' || name.startsWith('.') || INVALID_PROJECT_CHARS_RE.test(name)) {
    const err = new Error('非法的项目名称。');
    err.statusCode = 400;
    throw err;
  }

  const dest = path.resolve(WORKSPACE_ROOT, name);
  const realRoot = safeRealpath(WORKSPACE_ROOT) || WORKSPACE_ROOT;
  const realProjectRoot = safeRealpath(PROJECT_ROOT) || PROJECT_ROOT;

  if (path.dirname(dest) !== WORKSPACE_ROOT) {
    const err = new Error('非法的项目路径。');
    err.statusCode = 400;
    throw err;
  }

  let lstat;
  try {
    lstat = fs.lstatSync(dest);
  } catch {
    const err = new Error(`项目「${name}」不存在。`);
    err.statusCode = 404;
    throw err;
  }

  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    const err = new Error('只能删除工作区内的普通项目文件夹。');
    err.statusCode = 400;
    throw err;
  }

  const realDest = fs.realpathSync(dest);
  if (realDest === realProjectRoot || name === PROTECTED_PROJECT_NAME) {
    const err = new Error(`受保护的系统项目「${name}」不允许通过网页删除。`);
    err.statusCode = 403;
    throw err;
  }
  if (path.dirname(realDest) !== realRoot) {
    const err = new Error('禁止删除工作区之外的目录。');
    err.statusCode = 403;
    throw err;
  }

  const entries = fs.readdirSync(realDest);
  if (entries.length > 0 && !force) {
    const err = new Error(`项目「${name}」内仍有 ${entries.length} 个文件或子目录，需要二次确认后才能删除。`);
    err.statusCode = 409;
    err.nonEmpty = true;
    err.itemCount = entries.length;
    throw err;
  }

  if (entries.length === 0) {
    fs.rmdirSync(realDest);
  } else {
    fs.rmSync(realDest, { recursive: true, force: false });
  }

  return { ok: true, name, path: dest };
}
