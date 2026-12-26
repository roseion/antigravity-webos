import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {
  WORKSPACE_ROOT,
  UPLOADS_DIR,
  EXPORTS_DIR,
  GDRIVE_DIR,
  DATA_DIR,
  UPLOAD_PROXY_URL,
} from './config.mjs';
import {
  ZipValidationError,
  collectZipEntries,
  createTicketStore,
  streamZipResponse,
  defaultZipName,
} from './zip-stream.mjs';

const zipTickets = createTicketStore();

const MAX_BUILTIN_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB

const SKIP_BROWSE_DIRS = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  '.next',
  'dist',
]);

const MAX_BROWSE_ENTRIES = 300;
const MAX_TEXT_PREVIEW_BYTES = 512 * 1024; // 512 KB
const MAX_IMAGE_PREVIEW_BYTES = 15 * 1024 * 1024; // 15 MB

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']);
const TEXT_EXTS = new Set([
  '.txt', '.md', '.json', '.csv', '.log', '.yaml', '.yml', '.xml',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh',
  '.css', '.html', '.htm', '.ini', '.conf', '.toml', '.sql',
  '.go', '.rs', '.java', '.c', '.h', '.cpp',
]);

const DOWNLOAD_MIME = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function sendJson(res, status, data) {
  if (res.headersSent) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

export function decodePathSegment(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function isSafeSingleFilename(name) {
  if (typeof name !== 'string' || !name) return false;
  if (name === '.' || name === '..') return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  if (path.basename(name) !== name) return false;
  return true;
}

function detectFileKind(name) {
  const ext = path.extname(name).toLowerCase();
  return {
    ext,
    is_image: IMAGE_EXTS.has(ext),
    is_text: TEXT_EXTS.has(ext),
  };
}

function formatMtime(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  }
  return fs.realpathSync(dir);
}

// --- Upload service proxy (when WEBOS_UPLOAD_PROXY_URL is configured) ---

function proxyRequestToUploadService({ req, res, method, upstreamPath, forwardBody = false, extraHeaders = {}, previewHeaders = false }) {
  return new Promise((resolve) => {
    let targetUrl;
    try {
      targetUrl = new URL(upstreamPath, `${UPLOAD_PROXY_URL}/`);
    } catch {
      sendJson(res, 500, { error: 'WEBOS_UPLOAD_PROXY_URL 配置格式无效。' });
      resolve();
      return;
    }

    const client = targetUrl.protocol === 'https:' ? https : http;
    const headers = { ...extraHeaders };
    if (forwardBody) {
      if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
      if (req.headers['content-length']) headers['Content-Length'] = req.headers['content-length'];
    }

    const proxyReq = client.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method,
        headers,
        timeout: forwardBody ? 120000 : 15000,
      },
      (proxyRes) => {
        const outHeaders = {
          'Cache-Control': previewHeaders ? 'private, no-cache' : 'no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        if (proxyRes.headers['content-type']) {
          outHeaders['Content-Type'] = proxyRes.headers['content-type'];
        }
        if (proxyRes.headers['content-length']) {
          outHeaders['Content-Length'] = proxyRes.headers['content-length'];
        }
        if (previewHeaders) {
          outHeaders['Content-Security-Policy'] = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
        }

        res.writeHead(proxyRes.statusCode || 502, outHeaders);
        proxyRes.pipe(res);
        proxyRes.on('end', resolve);
        proxyRes.on('error', () => {
          if (!res.writableEnded) res.end();
          resolve();
        });
      }
    );

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('上传服务响应超时'));
    });

    proxyReq.on('error', (err) => {
      console.error(`[UPLOAD-PROXY-ERR] ${method} ${upstreamPath}: ${err.message}`);
      sendJson(res, 502, { error: `外部上传服务暂不可用：${err.message}` });
      resolve();
    });

    req.on('aborted', () => {
      proxyReq.destroy();
      resolve();
    });

    if (forwardBody) {
      req.pipe(proxyReq);
    } else {
      proxyReq.end();
    }
  });
}

// --- Built-in local uploads fallback (when WEBOS_UPLOAD_PROXY_URL is unset) ---

function builtinListUploads(res) {
  let realRoot;
  try {
    realRoot = ensureDir(UPLOADS_DIR);
  } catch (err) {
    sendJson(res, 500, { error: `无法访问上传目录：${err.message}` });
    return;
  }

  let entries;
  try {
    entries = fs.readdirSync(realRoot, { withFileTypes: true });
  } catch (err) {
    sendJson(res, 500, { error: `无法列出上传目录：${err.message}` });
    return;
  }

  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const candidate = path.join(realRoot, entry.name);
    let realFile;
    let stat;
    try {
      realFile = fs.realpathSync(candidate);
      if (!realFile.startsWith(realRoot + path.sep)) continue;
      stat = fs.statSync(realFile);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const kind = detectFileKind(entry.name);
    files.push({
      name: entry.name,
      size: stat.size,
      mtime: formatMtime(stat.mtimeMs),
      mtimeMs: stat.mtimeMs,
      is_image: kind.is_image,
      agent_path: path.join(UPLOADS_DIR, entry.name),
    });
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  sendJson(res, 200, {
    files: files.map(({ mtimeMs, ...rest }) => rest),
  });
}

function builtinUploadFile(req, res, baseFilename) {
  return new Promise((resolve) => {
    let realRoot;
    try {
      realRoot = ensureDir(UPLOADS_DIR);
    } catch (err) {
      sendJson(res, 500, { error: `无法准备上传目录：${err.message}` });
      resolve();
      return;
    }

    const safeBase = baseFilename
      .replace(/[/\\:*?"<>|\r\n\0]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, 120) || 'upload.bin';
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const finalName = `${stamp}-${safeBase}`;
    const destPath = path.join(realRoot, finalName);

    if (!destPath.startsWith(realRoot + path.sep)) {
      sendJson(res, 400, { error: '非法上传路径。' });
      resolve();
      return;
    }

    const out = fs.createWriteStream(destPath, { mode: 0o644 });
    let totalBytes = 0;
    let failed = false;

    const cleanup = () => {
      out.destroy();
      try { fs.unlinkSync(destPath); } catch {}
    };

    req.on('data', (chunk) => {
      if (failed) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BUILTIN_UPLOAD_BYTES) {
        failed = true;
        cleanup();
        sendJson(res, 413, { error: '单文件超过 100 MB 上限。' });
        req.destroy();
        resolve();
        return;
      }
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });

    req.on('end', () => {
      if (failed) return;
      out.end(() => {
        sendJson(res, 200, {
          ok: true,
          name: finalName,
          size: totalBytes,
          agent_path: path.join(UPLOADS_DIR, finalName),
        });
        resolve();
      });
    });

    req.on('aborted', () => {
      if (failed) return;
      failed = true;
      cleanup();
      resolve();
    });

    out.on('error', (err) => {
      if (failed) return;
      failed = true;
      cleanup();
      sendJson(res, 500, { error: `写入上传文件失败：${err.message}` });
      resolve();
    });
  });
}

function builtinRawUpload(res, name) {
  let realRoot;
  try {
    realRoot = ensureDir(UPLOADS_DIR);
  } catch (err) {
    sendJson(res, 500, { error: `无法访问上传目录：${err.message}` });
    return;
  }

  const candidate = path.join(realRoot, name);
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }

  if (!realFile.startsWith(realRoot + path.sep)) {
    sendJson(res, 403, { error: '禁止访问目录之外的文件。' });
    return;
  }

  let stat;
  try {
    stat = fs.statSync(realFile);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }
  if (!stat.isFile()) {
    sendJson(res, 400, { error: '只能预览普通文件。' });
    return;
  }

  const kind = detectFileKind(name);
  const mime = DOWNLOAD_MIME[kind.ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': String(stat.size),
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
  });
  const stream = fs.createReadStream(realFile);
  stream.on('error', () => {
    if (!res.writableEnded) res.end();
  });
  stream.pipe(res);
}

function builtinDeleteUpload(res, name) {
  let realRoot;
  try {
    realRoot = ensureDir(UPLOADS_DIR);
  } catch (err) {
    sendJson(res, 500, { error: `无法访问上传目录：${err.message}` });
    return;
  }

  const candidate = path.join(realRoot, name);
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }
  if (!realFile.startsWith(realRoot + path.sep)) {
    sendJson(res, 403, { error: '禁止删除目录之外的文件。' });
    return;
  }
  let stat;
  try {
    stat = fs.lstatSync(candidate);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }
  if (!stat.isFile()) {
    sendJson(res, 400, { error: '只能删除普通文件。' });
    return;
  }
  fs.unlinkSync(realFile);
  sendJson(res, 200, { ok: true, name });
}

// --- Unified Uploads API (proxy if WEBOS_UPLOAD_PROXY_URL set, else built-in) ---

export async function proxyListUploads(req, res) {
  if (!UPLOAD_PROXY_URL) {
    builtinListUploads(res);
    return;
  }
  await proxyRequestToUploadService({
    req,
    res,
    method: 'GET',
    upstreamPath: '/api/files',
  });
}

export async function proxyUploadFile(req, res) {
  const rawHeader = req.headers['x-filename'];
  const headerVal = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!headerVal || typeof headerVal !== 'string' || !headerVal.trim()) {
    sendJson(res, 400, { error: '缺少 X-Filename 请求头。' });
    return;
  }

  const decoded = decodePathSegment(headerVal.trim());
  const base = decoded ? path.basename(decoded.replace(/\\/g, '/')) : '';
  if (!base || base === '.' || base === '..') {
    sendJson(res, 400, { error: '文件名无效。' });
    return;
  }

  if (!UPLOAD_PROXY_URL) {
    await builtinUploadFile(req, res, base);
    return;
  }

  await proxyRequestToUploadService({
    req,
    res,
    method: 'POST',
    upstreamPath: '/api/upload',
    forwardBody: true,
    extraHeaders: {
      'X-Filename': encodeURIComponent(base),
    },
  });
}

export async function proxyRawUpload(req, res, rawNameParam) {
  const name = decodePathSegment(rawNameParam);
  if (!isSafeSingleFilename(name)) {
    sendJson(res, 400, { error: '非法的文件名。' });
    return;
  }

  if (!UPLOAD_PROXY_URL) {
    builtinRawUpload(res, name);
    return;
  }

  await proxyRequestToUploadService({
    req,
    res,
    method: 'GET',
    upstreamPath: `/raw/${encodeURIComponent(name)}`,
    previewHeaders: true,
  });
}

export async function proxyDeleteUpload(req, res, rawNameParam) {
  const name = decodePathSegment(rawNameParam);
  if (!isSafeSingleFilename(name)) {
    sendJson(res, 400, { error: '非法的文件名。' });
    return;
  }

  if (!UPLOAD_PROXY_URL) {
    builtinDeleteUpload(res, name);
    return;
  }

  await proxyRequestToUploadService({
    req,
    res,
    method: 'DELETE',
    upstreamPath: `/api/files/${encodeURIComponent(name)}`,
  });
}

// --- Exports Directory ---

export function listExports(res) {
  let realRoot;
  try {
    realRoot = ensureDir(EXPORTS_DIR);
  } catch (err) {
    sendJson(res, 500, { error: `无法读取成品目录：${err.message}` });
    return;
  }

  let entries;
  try {
    entries = fs.readdirSync(realRoot, { withFileTypes: true });
  } catch (err) {
    sendJson(res, 500, { error: `无法列出成品目录：${err.message}` });
    return;
  }

  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const candidate = path.join(realRoot, entry.name);
    let realFile;
    let stat;
    try {
      realFile = fs.realpathSync(candidate);
      if (!realFile.startsWith(realRoot + path.sep)) continue;
      stat = fs.statSync(realFile);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const kind = detectFileKind(entry.name);
    files.push({
      name: entry.name,
      size: stat.size,
      mtime: formatMtime(stat.mtimeMs),
      mtimeMs: stat.mtimeMs,
      is_image: kind.is_image,
      is_text: kind.is_text,
    });
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  sendJson(res, 200, {
    files: files.map(({ mtimeMs, ...rest }) => rest),
  });
}

export function downloadExport(req, res, rawNameParam, inline = false) {
  const name = decodePathSegment(rawNameParam);
  if (!isSafeSingleFilename(name)) {
    sendJson(res, 400, { error: '非法的文件名。' });
    return;
  }

  let realRoot;
  try {
    realRoot = ensureDir(EXPORTS_DIR);
  } catch (err) {
    sendJson(res, 500, { error: `无法访问成品目录：${err.message}` });
    return;
  }

  const candidate = path.join(realRoot, name);
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }

  if (!realFile.startsWith(realRoot + path.sep)) {
    sendJson(res, 403, { error: '禁止访问目录之外的文件。' });
    return;
  }

  let stat;
  try {
    stat = fs.statSync(realFile);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }

  if (!stat.isFile()) {
    sendJson(res, 400, { error: '只能下载普通文件。' });
    return;
  }

  const kind = detectFileKind(name);
  const mime = DOWNLOAD_MIME[kind.ext] || 'application/octet-stream';
  const encodedName = encodeURIComponent(name);
  const allowInline = inline && (kind.is_image || kind.is_text);
  const disposition = allowInline
    ? `inline; filename*=UTF-8''${encodedName}`
    : `attachment; filename*=UTF-8''${encodedName}`;

  const headers = {
    'Content-Type': mime,
    'Content-Length': String(stat.size),
    'Content-Disposition': disposition,
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
  };
  if (allowInline) {
    headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
  }

  res.writeHead(200, headers);
  const stream = fs.createReadStream(realFile);
  stream.on('error', () => {
    if (!res.writableEnded) res.end();
  });
  stream.pipe(res);
}

export function deleteExport(res, rawNameParam) {
  const name = decodePathSegment(rawNameParam);
  if (!isSafeSingleFilename(name)) {
    sendJson(res, 400, { error: '非法的文件名。' });
    return;
  }

  let realRoot;
  try {
    realRoot = ensureDir(EXPORTS_DIR);
  } catch (err) {
    sendJson(res, 500, { error: `无法访问成品目录：${err.message}` });
    return;
  }

  const candidate = path.join(realRoot, name);
  let realFile;
  try {
    realFile = fs.realpathSync(candidate);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }

  if (!realFile.startsWith(realRoot + path.sep)) {
    sendJson(res, 403, { error: '禁止删除目录之外的文件。' });
    return;
  }

  let stat;
  try {
    stat = fs.lstatSync(candidate);
  } catch {
    sendJson(res, 404, { error: '文件不存在。' });
    return;
  }

  if (!stat.isFile()) {
    sendJson(res, 400, { error: '只能删除普通文件。' });
    return;
  }

  try {
    fs.unlinkSync(realFile);
    sendJson(res, 200, { ok: true, name });
  } catch (err) {
    sendJson(res, 500, { error: `删除失败：${err.message}` });
  }
}

export function saveExportMarkdown(baseTitle, content) {
  const realRoot = ensureDir(EXPORTS_DIR);
  const safeBase = String(baseTitle || 'chat-export')
    .replace(/[/\\:*?"<>|\r\n\0]/g, '_')
    .replace(/\s+/g, '-')
    .replace(/^[-_.]+/, '')
    .slice(0, 60) || 'chat-export';
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const filename = `${stamp}-${safeBase}.md`;
  if (!isSafeSingleFilename(filename)) {
    throw new Error('生成导出文件名失败。');
  }
  const dest = path.join(realRoot, filename);
  if (!dest.startsWith(realRoot + path.sep)) {
    throw new Error('导出路径异常。');
  }
  fs.writeFileSync(dest, content, 'utf8');
  return {
    ok: true,
    name: filename,
    path: path.join(EXPORTS_DIR, filename),
  };
}

// --- Read-only Directory Browser (optional gdrive & workspace) ---

function getBrowseRoots() {
  const roots = {
    workspace: {
      dir: WORKSPACE_ROOT,
      label: `项目 (${path.basename(WORKSPACE_ROOT)})`,
    },
  };
  if (GDRIVE_DIR) {
    roots.gdrive = {
      dir: GDRIVE_DIR,
      label: '云盘 (gdrive)',
    };
  }
  return roots;
}

function isBlockedSensitivePath(realPath) {
  const base = path.basename(realPath);
  if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) {
    return true;
  }
  let realDataDir = DATA_DIR;
  try {
    realDataDir = fs.realpathSync(DATA_DIR);
  } catch {
    // use resolved DATA_DIR
  }
  if (realPath === realDataDir || realPath.startsWith(realDataDir + path.sep)) {
    return true;
  }
  return false;
}

function normalizeSubPath(rawSub) {
  if (!rawSub) return '';
  if (typeof rawSub !== 'string') return null;
  if (rawSub.includes('\0') || rawSub.includes('\\')) return null;
  const trimmed = rawSub.replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  const parts = trimmed.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return null;
  }
  return parts.join('/');
}

function resolveBrowseTarget(rootKey, rawSub) {
  const roots = getBrowseRoots();
  const cfg = roots[rootKey];
  if (!cfg) {
    return { errorStatus: 400, error: '不支持或未启用的浏览目录类型。' };
  }
  const sub = normalizeSubPath(rawSub || '');
  if (sub === null) {
    return { errorStatus: 400, error: '非法的子目录路径。' };
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(cfg.dir);
  } catch (err) {
    return { errorStatus: 500, error: `无法访问根目录：${err.message}` };
  }

  const candidate = sub ? path.join(realRoot, sub) : realRoot;
  let realTarget;
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    return { errorStatus: 404, error: '目录或文件不存在。' };
  }

  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    return { errorStatus: 403, error: '禁止访问允许目录之外的路径。' };
  }

  if (isBlockedSensitivePath(realTarget)) {
    return { errorStatus: 403, error: '出于安全保护，禁止通过文件浏览器访问敏感配置目录。' };
  }

  const displayPath = sub ? path.join(cfg.dir, sub) : cfg.dir;
  return {
    rootKey,
    rootLabel: cfg.label,
    rootDir: cfg.dir,
    realRoot,
    sub,
    realTarget,
    displayPath,
  };
}

function withTimeout(promise, ms, errMsg) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(errMsg)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function listBrowseDir(res, rootKey, rawSub = '') {
  const resolved = resolveBrowseTarget(rootKey, rawSub);
  if (resolved.error) {
    sendJson(res, resolved.errorStatus, { error: resolved.error });
    return;
  }

  let targetStat;
  try {
    targetStat = await withTimeout(
      fs.promises.stat(resolved.realTarget),
      8000,
      '读取目录超时，请稍后重试。'
    );
  } catch (err) {
    sendJson(res, 500, { error: err.message });
    return;
  }

  if (!targetStat.isDirectory()) {
    sendJson(res, 400, { error: '目标不是文件夹。' });
    return;
  }

  let dirents;
  try {
    dirents = await withTimeout(
      fs.promises.readdir(resolved.realTarget, { withFileTypes: true }),
      8000,
      '读取目录列表超时（云盘同步中可稍后重试）。'
    );
  } catch (err) {
    sendJson(res, 500, { error: `读取目录失败：${err.message}` });
    return;
  }

  const dirs = [];
  const files = [];
  let truncated = false;

  for (const dirent of dirents) {
    const name = dirent.name;
    if (!name || name.startsWith('.')) continue;

    const childPath = path.join(resolved.realTarget, name);
    if (isBlockedSensitivePath(childPath)) continue;

    let isDir = dirent.isDirectory();
    let isFile = dirent.isFile();
    let stat = null;

    try {
      if (dirent.isSymbolicLink()) {
        const realChild = fs.realpathSync(childPath);
        if (!realChild.startsWith(resolved.realRoot + path.sep)) continue;
        if (isBlockedSensitivePath(realChild)) continue;
        stat = await fs.promises.stat(realChild);
        isDir = stat.isDirectory();
        isFile = stat.isFile();
      } else if (isFile) {
        stat = await fs.promises.stat(childPath);
      }
    } catch {
      continue;
    }

    if (isDir) {
      if (SKIP_BROWSE_DIRS.has(name)) continue;
      const childSub = resolved.sub ? `${resolved.sub}/${name}` : name;
      dirs.push({
        name,
        type: 'dir',
        sub: childSub,
        agent_path: path.join(resolved.rootDir, childSub),
        size: 0,
        mtime: '',
        is_image: false,
        is_text: false,
      });
    } else if (isFile && stat) {
      const childSub = resolved.sub ? `${resolved.sub}/${name}` : name;
      const kind = detectFileKind(name);
      files.push({
        name,
        type: 'file',
        sub: childSub,
        agent_path: path.join(resolved.rootDir, childSub),
        size: stat.size,
        mtime: formatMtime(stat.mtimeMs),
        is_image: kind.is_image,
        is_text: kind.is_text,
      });
    }

    if (dirs.length + files.length >= MAX_BROWSE_ENTRIES) {
      truncated = true;
      break;
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const breadcrumbs = [{ label: resolved.rootLabel, sub: '' }];
  if (resolved.sub) {
    const segs = resolved.sub.split('/');
    let acc = '';
    for (const seg of segs) {
      acc = acc ? `${acc}/${seg}` : seg;
      breadcrumbs.push({ label: seg, sub: acc });
    }
  }

  sendJson(res, 200, {
    root: resolved.rootKey,
    sub: resolved.sub,
    displayPath: resolved.displayPath,
    breadcrumbs,
    entries: [...dirs, ...files],
    truncated,
  });
}

export async function previewBrowseFile(req, res, rootKey, rawSub = '') {
  const resolved = resolveBrowseTarget(rootKey, rawSub);
  if (resolved.error) {
    sendJson(res, resolved.errorStatus, { error: resolved.error });
    return;
  }
  if (!resolved.sub) {
    sendJson(res, 400, { error: '请指定要预览的文件路径。' });
    return;
  }

  let stat;
  try {
    stat = await withTimeout(
      fs.promises.stat(resolved.realTarget),
      8000,
      '读取文件信息超时。'
    );
  } catch (err) {
    sendJson(res, 404, { error: `无法读取文件：${err.message}` });
    return;
  }

  if (!stat.isFile()) {
    sendJson(res, 400, { error: '只能预览普通文件。' });
    return;
  }

  const name = path.basename(resolved.realTarget);
  const kind = detectFileKind(name);
  const encodedName = encodeURIComponent(name);

  if (kind.is_image && kind.ext !== '.svg') {
    if (stat.size > MAX_IMAGE_PREVIEW_BYTES) {
      sendJson(res, 413, { error: '图片超过 15 MB，暂不支持在线预览。' });
      return;
    }
    const mime = DOWNLOAD_MIME[kind.ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': String(stat.size),
      'Content-Disposition': `inline; filename*=UTF-8''${encodedName}`,
      'Cache-Control': 'private, no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self' data:;",
    });
    const stream = fs.createReadStream(resolved.realTarget);
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
    return;
  }

  if (kind.is_text || kind.ext === '.svg') {
    const readLen = Math.min(stat.size, MAX_TEXT_PREVIEW_BYTES);
    let fh;
    try {
      fh = await fs.promises.open(resolved.realTarget, 'r');
      const buf = Buffer.alloc(readLen);
      const { bytesRead } = await fh.read(buf, 0, readLen, 0);
      let text = buf.subarray(0, bytesRead).toString('utf8');
      if (stat.size > MAX_TEXT_PREVIEW_BYTES) {
        text += '\n\n---（文件较大，仅展示前 512 KB 预览内容）---\n';
      }
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `inline; filename*=UTF-8''${encodedName}`,
        'Cache-Control': 'private, no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none';",
      });
      res.end(text);
    } catch (err) {
      sendJson(res, 500, { error: `读取文件内容失败：${err.message}` });
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
    return;
  }

  sendJson(res, 415, { error: '该文件类型暂不支持在线预览，可直接点击「插入对话」交给 AI 处理。' });
}

export function createZipTicket(_req, res, body = {}) {
  try {
    const scope = String(body.scope || 'exports');
    const items = body.items;

    let rootDir;
    let allowDirs = false;
    let filterSensitive = false;
    if (scope === 'exports') {
      rootDir = EXPORTS_DIR;
    } else if (scope === 'uploads') {
      rootDir = UPLOADS_DIR;
    } else if (scope === 'workspace') {
      rootDir = WORKSPACE_ROOT;
      allowDirs = true;
      filterSensitive = true;
    } else if (scope === 'gdrive') {
      if (!GDRIVE_DIR || !fs.existsSync(GDRIVE_DIR)) {
        sendJson(res, 404, { error: 'Google Drive 当前未挂载或未配置。' });
        return;
      }
      rootDir = GDRIVE_DIR;
      allowDirs = true;
      filterSensitive = true;
    } else {
      sendJson(res, 400, { error: `不支持的打包范围：${scope}` });
      return;
    }

    const { entries, totalBytes } = collectZipEntries({
      rootDir,
      items,
      allowDirs,
      filterSensitive,
    });
    const filename = defaultZipName(scope);
    const ticket = zipTickets.create({ entries, filename });
    sendJson(res, 200, {
      ok: true,
      ticket,
      fileCount: entries.length,
      totalBytes,
      filename,
      downloadUrl: `./api/files/zip/${ticket}`,
    });
  } catch (err) {
    const status = err instanceof ZipValidationError ? err.statusCode : 500;
    sendJson(res, status, { error: err?.message || '创建打包任务失败。' });
  }
}

export async function downloadZipTicket(req, res, ticket) {
  const rec = zipTickets.consume(String(ticket || '').trim());
  if (!rec) {
    sendJson(res, 404, { error: '打包下载令牌无效或已过期，请重新勾选下载。' });
    return;
  }
  await streamZipResponse(req, res, { entries: rec.entries, archiveFilename: rec.filename });
}
