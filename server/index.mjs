import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import {
  HOST,
  PORT,
  PUBLIC_DIR,
  DEFAULT_CWD,
  WORKSPACE_ROOT,
  listWorkspaces,
  resolveAllowedCwd,
  createProject,
  deleteProject,
} from './config.mjs';
import {
  getAuthRequestState,
  setPassword,
  verifyPassword,
  createSessionCookie,
  clearSessionCookie,
  getClientIp,
  checkRateLimit,
  recordLoginFailure,
  clearLoginFailure,
} from './auth.mjs';
import { fetchUsage } from './usage.mjs';
import { AcpClient } from './acp-client.mjs';
import {
  proxyListUploads,
  proxyUploadFile,
  proxyRawUpload,
  proxyDeleteUpload,
  listExports,
  downloadExport,
  deleteExport,
  saveExportMarkdown,
  listBrowseDir,
  previewBrowseFile,
  createZipTicket,
  downloadZipTicket,
} from './files.mjs';
import {
  getAllMeta,
  getMeta,
  updateMeta,
  deleteConversationOnDisk,
  formatSessionMarkdown,
} from './sessions-meta.mjs';
import { getSystemStatus, getAgyTools } from './system.mjs';
import { deleteSessionStats } from './stats.mjs';
import { getOrchestratorView, saveOrchestratorConfig, saveWebosPrefs, clearModelsCache } from './orchestrator.mjs';
import {
  getApiKeyStatus,
  saveGeminiApiKey,
  clearGeminiApiKey,
  setModelProvider,
  readModelProvider,
} from './apikey.mjs';
import {
  getRemoteControlStatus,
  startRemoteControl,
  stopRemoteControl,
} from './remote-control.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const acp = new AcpClient();
const wss = new WebSocketServer({ noServer: true });
const wsClients = new Set();

acp.on('event', (event) => {
  const payload = JSON.stringify(event);
  for (const ws of wsClients) {
    if (ws.readyState === ws.OPEN) {
      ws.send(payload);
    }
  }
});

// Heartbeat to keep idle WebSockets alive through reverse proxies
const heartbeat = setInterval(() => {
  for (const ws of wsClients) {
    if (ws.isAlive === false) {
      wsClients.delete(ws);
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      // ignore
    }
  }
}, 30000);
heartbeat.unref();

wss.on('connection', (ws) => {
  ws.isAlive = true;
  wsClients.add(ws);
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('close', () => {
    wsClients.delete(ws);
  });
  ws.on('error', () => {
    wsClients.delete(ws);
  });
  ws.send(JSON.stringify({ type: 'acp_status', status: acp.initialized ? 'connected' : 'connecting' }));
});

function sendJson(res, status, data, extraHeaders = {}) {
  if (status >= 400 && data?.error) {
    const req = res.req;
    const pathLabel = req?.url ? req.url.split('?')[0] : '';
    console.error(`[API-ERR] ${req?.method || ''} ${pathLabel} -> ${status}: ${data.error}`);
  }
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大。'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON 格式无效。'));
      }
    });
    req.on('error', reject);
  });
}

function requireAuth(req, res) {
  const state = getAuthRequestState(req);
  if (!state.configured) {
    sendJson(res, 401, { error: '尚未设置登录密码，请先在终端运行 webos.sh passwd。', configured: false });
    return false;
  }
  if (!state.authenticated) {
    sendJson(res, 401, { error: '未登录或登录已过期，请重新输入密码。', configured: true });
    return false;
  }
  return true;
}

function serveStatic(res, reqPath) {
  let rel = reqPath === '/' ? '/index.html' : reqPath;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    sendJson(res, 400, { error: '无效路径。' });
    return;
  }
  const safePath = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== PUBLIC_DIR) {
    sendJson(res, 403, { error: '禁止访问。' });
    return;
  }

  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('未找到页面');
    return;
  }

  if (stat.isDirectory()) {
    const indexFile = path.join(fullPath, 'index.html');
    if (fs.existsSync(indexFile)) {
      serveFile(res, indexFile);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('未找到页面');
    return;
  }

  serveFile(res, fullPath);
}

function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || 'GET';

  // --- Public endpoints ---
  if (method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, version: '1.12.0', uptime: Math.floor(process.uptime()) });
    return;
  }

  if (method === 'GET' && pathname === '/api/auth/status') {
    sendJson(res, 200, getAuthRequestState(req));
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const state = getAuthRequestState(req);
    if (!state.configured) {
      sendJson(res, 400, { error: '尚未设置访问密码，请先在终端运行 webos.sh passwd。' });
      return;
    }
    const ip = getClientIp(req);
    const limit = checkRateLimit(ip);
    if (!limit.allowed) {
      sendJson(res, 429, {
        error: `尝试次数过多，请 ${limit.retryAfterSec} 秒后再试。`,
        retryAfterSec: limit.retryAfterSec,
      });
      return;
    }

    const body = await readJsonBody(req);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!verifyPassword(password)) {
      const fail = recordLoginFailure(ip);
      if (fail.locked) {
        sendJson(res, 429, {
          error: `密码错误次数过多，已临时锁定 ${fail.retryAfterSec} 秒。`,
          retryAfterSec: fail.retryAfterSec,
        });
      } else {
        sendJson(res, 401, {
          error: `密码不正确，还可尝试 ${fail.remainingAttempts} 次。`,
        });
      }
      return;
    }

    clearLoginFailure(ip);
    const cookie = createSessionCookie(req);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const cookie = clearSessionCookie(req);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
    return;
  }

  // --- Authenticated endpoints ---
  if (!requireAuth(req, res)) return;

  if (method === 'POST' && pathname === '/api/auth/change-password') {
    const body = await readJsonBody(req);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!verifyPassword(currentPassword)) {
      sendJson(res, 401, { error: '当前密码不正确。' });
      return;
    }
    if (newPassword.length < 6) {
      sendJson(res, 400, { error: '新密码长度至少需要 6 个字符。' });
      return;
    }
    setPassword(newPassword);
    const cookie = createSessionCookie(req);
    console.log('[AUTH] 登录密码已在线修改');
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
    return;
  }

  if (method === 'GET' && pathname === '/api/system/status') {
    const status = await getSystemStatus();
    sendJson(res, 200, status);
    return;
  }

  if (method === 'GET' && pathname === '/api/system/tools') {
    const forceRefresh = searchParams.get('refresh') === '1';
    const tools = await getAgyTools(forceRefresh);
    sendJson(res, 200, tools);
    return;
  }

  // --- Mobile / Web Remote Control (agy remote-control) ---
  if (method === 'GET' && pathname === '/api/remote-control/status') {
    const status = await getRemoteControlStatus();
    sendJson(res, 200, status);
    return;
  }

  if (method === 'POST' && pathname === '/api/remote-control/start') {
    const body = await readJsonBody(req);
    try {
      const status = await startRemoteControl(body.name || '');
      console.log(`[API] POST /api/remote-control/start -> 200 (active=${status.active})`);
      sendJson(res, 200, { ok: true, ...status });
    } catch (err) {
      sendJson(res, err?.statusCode || 500, { error: err?.message || '启动手机远程控制失败。' });
    }
    return;
  }

  if (method === 'POST' && pathname === '/api/remote-control/stop') {
    try {
      const status = await stopRemoteControl();
      console.log(`[API] POST /api/remote-control/stop -> 200 (active=${status.active})`);
      sendJson(res, 200, { ok: true, ...status });
    } catch (err) {
      sendJson(res, err?.statusCode || 500, { error: err?.message || '停止手机远程控制失败。' });
    }
    return;
  }

  if (method === 'GET' && pathname === '/api/models/orchestrator') {
    const forceRefresh = searchParams.get('refresh') === '1';
    const view = await getOrchestratorView(forceRefresh);
    sendJson(res, 200, view);
    return;
  }

  if (method === 'POST' && pathname === '/api/models/orchestrator') {
    const body = await readJsonBody(req);
    let orchestrator;
    try {
      orchestrator = await saveOrchestratorConfig({
        planner: body.planner,
        executor: body.executor,
      });
    } catch (err) {
      const status = err?.statusCode || 400;
      sendJson(res, status, { error: err?.message || '保存 Orchestrator 设置失败。' });
      return;
    }

    const prefs = saveWebosPrefs({
      defaultNewChatOrchestrator:
        body.defaultNewChatOrchestrator !== undefined ? Boolean(body.defaultNewChatOrchestrator) : true,
    });

    let appliedImmediately = false;
    try {
      appliedImmediately = await acp.recycleIfIdle();
    } catch (err) {
      console.error(`[ACP] 刷新引擎失败（配置已保存）：${err?.message || err}`);
    }
    console.log(
      `[API] POST /api/models/orchestrator -> 200 (planner=${orchestrator.planner || 'default'}, executor=${orchestrator.executor || 'default'}, defaultNewChat=${prefs.defaultNewChatOrchestrator}, recycled=${appliedImmediately})`
    );
    sendJson(res, 200, {
      ok: true,
      orchestrator,
      defaultNewChatOrchestrator: prefs.defaultNewChatOrchestrator,
      appliedImmediately,
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/workspaces') {
    sendJson(res, 200, listWorkspaces());
    return;
  }

  if (method === 'POST' && pathname === '/api/projects') {
    const body = await readJsonBody(req);
    try {
      const project = createProject(body.name);
      console.log(`[API] POST /api/projects -> 201 (${project.name})`);
      sendJson(res, 201, { ok: true, project, ...listWorkspaces() });
    } catch (err) {
      const status = err?.statusCode || 400;
      sendJson(res, status, { error: err?.message || '创建项目失败。' });
    }
    return;
  }

  const projectDeleteMatch = pathname.match(/^\/api\/projects\/(.+)$/);
  if (method === 'DELETE' && projectDeleteMatch) {
    let name;
    try {
      name = decodeURIComponent(projectDeleteMatch[1]);
    } catch {
      sendJson(res, 400, { error: '非法的项目名称编码。' });
      return;
    }

    // Refuse if any active conversation is currently running inside this project
    const targetDir = path.resolve(WORKSPACE_ROOT, name);
    for (const s of acp.sessions.values()) {
      if (s.running && (s.cwd === targetDir || (s.cwd || '').startsWith(targetDir + path.sep))) {
        sendJson(res, 409, { error: '该项目下有正在运行中的对话，请先停止后再删除。' });
        return;
      }
    }

    const force = searchParams.get('force') === '1';
    try {
      const result = deleteProject(name, force);
      console.log(`[API] DELETE /api/projects/${result.name} -> 200 (force=${force})`);
      sendJson(res, 200, { ...result, ...listWorkspaces() });
    } catch (err) {
      const status = err?.statusCode || 400;
      sendJson(res, status, {
        error: err?.message || '删除项目失败。',
        nonEmpty: Boolean(err?.nonEmpty),
        itemCount: err?.itemCount || 0,
      });
    }
    return;
  }

  if (method === 'GET' && pathname === '/api/models/apikey') {
    sendJson(res, 200, getApiKeyStatus());
    return;
  }

  if (method === 'POST' && pathname === '/api/models/apikey') {
    const body = await readJsonBody(req);
    let saved;
    try {
      saved = saveGeminiApiKey(body.apiKey);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { error: err?.message || '保存密钥失败。' });
      return;
    }
    const provider = readModelProvider();
    let appliedImmediately = true;
    if (provider === 'gemini') {
      clearModelsCache();
      try {
        appliedImmediately = await acp.recycleIfIdle();
      } catch {
        appliedImmediately = false;
      }
    }
    console.log(`[API] POST /api/models/apikey -> 200 (masked=${saved.masked}, provider=${provider})`);
    sendJson(res, 200, { ok: true, ...saved, provider, appliedImmediately });
    return;
  }

  if (method === 'DELETE' && pathname === '/api/models/apikey') {
    const cleared = clearGeminiApiKey();
    clearModelsCache();
    let appliedImmediately = false;
    try {
      appliedImmediately = await acp.recycleIfIdle();
    } catch {
      appliedImmediately = false;
    }
    console.log('[API] DELETE /api/models/apikey -> 200 (reset to account)');
    sendJson(res, 200, { ok: true, ...cleared, appliedImmediately });
    return;
  }

  if (method === 'POST' && pathname === '/api/models/provider') {
    const body = await readJsonBody(req);
    if (acp.hasRunningSession()) {
      sendJson(res, 409, { error: '当前有对话正在运行任务中，请先等待完成或停止后再切换计费模式。' });
      return;
    }
    let provider;
    try {
      provider = setModelProvider(body.provider);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { error: err?.message || '切换计费模式失败。' });
      return;
    }
    clearModelsCache();
    let appliedImmediately = false;
    try {
      appliedImmediately = await acp.recycleIfIdle();
    } catch (err) {
      console.error(`[ACP] 切换 provider 刷新引擎失败：${err?.message || err}`);
    }
    console.log(`[API] POST /api/models/provider -> 200 (provider=${provider}, recycled=${appliedImmediately})`);
    sendJson(res, 200, { ok: true, ...getApiKeyStatus(), appliedImmediately });
    return;
  }

  if (method === 'GET' && pathname === '/api/usage') {
    const forceRefresh = searchParams.get('refresh') === '1';
    const data = await fetchUsage(forceRefresh);
    console.log(`[API] GET /api/usage -> 200 (${(data.rows || []).length} rows, cache=${data.fromCache})`);
    sendJson(res, 200, { ...data, tierName: acp.tier?.name || '', modelProvider: readModelProvider() });
    return;
  }

  // --- Uploads (proxy if WEBOS_UPLOAD_PROXY_URL set, else built-in local storage) ---
  if (method === 'GET' && pathname === '/api/uploads') {
    await proxyListUploads(req, res);
    return;
  }

  if (method === 'POST' && pathname === '/api/uploads') {
    await proxyUploadFile(req, res);
    return;
  }

  const uploadRawMatch = pathname.match(/^\/api\/uploads\/raw\/(.+)$/);
  if (method === 'GET' && uploadRawMatch) {
    await proxyRawUpload(req, res, uploadRawMatch[1]);
    return;
  }

  const uploadDeleteMatch = pathname.match(/^\/api\/uploads\/(.+)$/);
  if (method === 'DELETE' && uploadDeleteMatch) {
    await proxyDeleteUpload(req, res, uploadDeleteMatch[1]);
    return;
  }

  // --- Exports directory ---
  if (method === 'GET' && pathname === '/api/exports') {
    listExports(res);
    return;
  }

  const exportDownloadMatch = pathname.match(/^\/api\/exports\/download\/(.+)$/);
  if (method === 'GET' && exportDownloadMatch) {
    downloadExport(req, res, exportDownloadMatch[1], searchParams.get('inline') === '1');
    return;
  }

  const exportDeleteMatch = pathname.match(/^\/api\/exports\/(.+)$/);
  if (method === 'DELETE' && exportDeleteMatch) {
    deleteExport(res, exportDeleteMatch[1]);
    return;
  }

  // --- Read-only directory browser (gdrive & workspace) ---
  if (method === 'GET' && pathname === '/api/browse') {
    await listBrowseDir(res, searchParams.get('root') || '', searchParams.get('sub') || '');
    return;
  }

  if (method === 'GET' && pathname === '/api/browse/preview') {
    await previewBrowseFile(req, res, searchParams.get('root') || '', searchParams.get('sub') || '');
    return;
  }

  // --- Multi-file ZIP streaming download (authenticated + CSRF + one-time ticket) ---
  if (method === 'POST' && pathname === '/api/files/zip') {
    if (req.headers['x-webos-request'] !== '1') {
      sendJson(res, 403, { error: 'Missing X-WebOS-Request header' });
      return;
    }
    const body = await readJsonBody(req, 128 * 1024);
    createZipTicket(req, res, body);
    return;
  }

  const zipMatch = pathname.match(/^\/api\/files\/zip\/([a-f0-9]{16,64})$/);
  if (method === 'GET' && zipMatch) {
    await downloadZipTicket(req, res, zipMatch[1]);
    return;
  }

  if (method === 'GET' && pathname === '/api/sessions') {
    const rawSessions = await acp.listSessions();
    const metaMap = getAllMeta();
    const sessions = rawSessions.map((s) => {
      const m = metaMap[s.sessionId] || {};
      return {
        ...s,
        customTitle: m.customTitle || '',
        pinned: Boolean(m.pinned),
      };
    });
    sessions.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
    console.log(`[API] GET /api/sessions -> 200 (${sessions.length} sessions)`);
    sendJson(res, 200, { sessions });
    return;
  }

  if (method === 'POST' && pathname === '/api/sessions') {
    const body = await readJsonBody(req);
    const requestedCwd = body.cwd || DEFAULT_CWD;
    const cwd = resolveAllowedCwd(requestedCwd);
    if (!cwd) {
      sendJson(res, 400, { error: '不支持的工作目录，请选择允许范围内的文件夹。' });
      return;
    }
    const session = await acp.createSession(cwd);
    sendJson(res, 201, { session });
    return;
  }

  // Session sub-routes: /api/sessions/:id/...
  const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)(?:\/([^/]+))?$/);
  if (sessionMatch) {
    const sessionId = decodeURIComponent(sessionMatch[1]);
    const action = sessionMatch[2] || '';

    if (method === 'GET' && !action) {
      const cwdParam = searchParams.get('cwd') || '';
      const cwd = cwdParam ? resolveAllowedCwd(cwdParam) || cwdParam : undefined;
      const session = await acp.getOrLoadSession(sessionId, cwd);
      const m = getMeta(sessionId);
      sendJson(res, 200, {
        session: {
          ...session,
          customTitle: m.customTitle || '',
          pinned: Boolean(m.pinned),
        },
      });
      return;
    }

    if ((method === 'POST' || method === 'PATCH') && action === 'meta') {
      const body = await readJsonBody(req);
      const meta = updateMeta(sessionId, {
        customTitle: body.customTitle,
        pinned: body.pinned,
      });
      sendJson(res, 200, { ok: true, meta });
      return;
    }

    if (method === 'GET' && action === 'stats') {
      const cwdParam = searchParams.get('cwd') || '';
      const cwd = cwdParam ? resolveAllowedCwd(cwdParam) || cwdParam : undefined;
      await acp.getOrLoadSession(sessionId, cwd);
      const stats = acp.getSessionStats(sessionId);
      sendJson(res, 200, { stats });
      return;
    }

    if (method === 'DELETE' && !action) {
      const live = acp.sessions.get(sessionId);
      if (live?.running) {
        sendJson(res, 409, { error: '该对话正在运行任务中，请先停止后再删除。' });
        return;
      }
      await deleteConversationOnDisk(sessionId);
      deleteSessionStats(sessionId);
      acp.sessions.delete(sessionId);
      console.log(`[API] DELETE /api/sessions/${sessionId} -> 200`);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && action === 'export') {
      const cwdParam = searchParams.get('cwd') || '';
      const cwd = cwdParam ? resolveAllowedCwd(cwdParam) || cwdParam : undefined;
      const session = await acp.getOrLoadSession(sessionId, cwd);
      const m = getMeta(sessionId);
      const displayTitle = m.customTitle || session.title || '对话记录';
      const md = formatSessionMarkdown(session, displayTitle);
      const safeName = displayTitle.replace(/[/\\:*?"<>|\r\n\0]/g, '_').slice(0, 50) || 'chat';
      const filename = `${safeName}.md`;
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(md);
      return;
    }

    if (method === 'POST' && action === 'export-to-exports') {
      const body = await readJsonBody(req);
      const cwdParam = body.cwd || '';
      const cwd = cwdParam ? resolveAllowedCwd(cwdParam) || cwdParam : undefined;
      const session = await acp.getOrLoadSession(sessionId, cwd);
      const m = getMeta(sessionId);
      const displayTitle = m.customTitle || session.title || '对话记录';
      const md = formatSessionMarkdown(session, displayTitle);
      const saved = saveExportMarkdown(displayTitle, md);
      sendJson(res, 200, saved);
      return;
    }

    if (method === 'POST' && action === 'prompt') {
      const body = await readJsonBody(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) {
        sendJson(res, 400, { error: '消息内容不能为空。' });
        return;
      }
      const cwd = body.cwd ? resolveAllowedCwd(body.cwd) || body.cwd : undefined;
      await acp.sendPrompt(sessionId, text, cwd);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && action === 'cancel') {
      acp.cancelTurn(sessionId);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && action === 'config') {
      const body = await readJsonBody(req);
      const { configId, value } = body;
      if (!configId || value === undefined) {
        sendJson(res, 400, { error: '缺少配置参数。' });
        return;
      }
      const cwd = body.cwd ? resolveAllowedCwd(body.cwd) || body.cwd : undefined;
      const updated = await acp.setConfigOption(sessionId, configId, value, cwd);
      sendJson(res, 200, updated);
      return;
    }

    if (method === 'POST' && action === 'auto-approve') {
      const body = await readJsonBody(req);
      const cwd = body.cwd ? resolveAllowedCwd(body.cwd) || body.cwd : undefined;
      const resData = await acp.setAutoApprove(sessionId, Boolean(body.enabled), cwd);
      sendJson(res, 200, resData);
      return;
    }

    if (method === 'POST' && action === 'permission') {
      const body = await readJsonBody(req);
      const { requestId, optionId, cancelled } = body;
      if (!requestId) {
        sendJson(res, 400, { error: '缺少 requestId。' });
        return;
      }
      acp.respondPermission(sessionId, requestId, { optionId, cancelled });
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  sendJson(res, 404, { error: '接口不存在。' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, url);
    } catch (err) {
      const msg = err?.message || '服务器内部错误。';
      console.error(`[API-ERR] ${req.method} ${url.pathname} -> 500: ${msg}`);
      sendJson(res, 500, { error: msg });
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: '不支持的请求方法。' });
    return;
  }

  serveStatic(res, url.pathname);
});

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  const authState = getAuthRequestState(req);
  if (!authState.authenticated) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`WebOS 服务已启动：http://${HOST}:${PORT}`);
  acp.start();
});

function shutdown() {
  clearInterval(heartbeat);
  for (const ws of wsClients) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  acp.shutdown();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
