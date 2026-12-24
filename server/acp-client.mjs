import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { DEFAULT_CWD, getAgyBaseEnv } from './config.mjs';
import {
  extractUsageFromPayload,
  recordTurnStats,
  buildSessionStatsView,
} from './stats.mjs';
import { applyProviderEnv, readModelProvider } from './apikey.mjs';
import { readWebosPrefs } from './orchestrator.mjs';

const METADATA_RPC_TIMEOUT_MS = 20000;

function getAgyEnv() {
  return applyProviderEnv(getAgyBaseEnv());
}

function makeId(prefix = 'msg') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

export class AcpClient extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.buffer = '';
    this.nextRpcId = 1;
    this.pendingRpcs = new Map(); // id -> { resolve, reject, timer, method }
    this.initialized = false;
    this.initPromise = null;
    this.shuttingDown = false;
    this.restartTimer = null;
    this.sessions = new Map(); // sessionId -> SessionState
    this.loadingPromises = new Map(); // sessionId -> Promise
    this.tier = null;
  }

  start() {
    if (this.proc || this.shuttingDown) return;
    this.ensureInitialized().catch((err) => {
      this.emitEvent({
        type: 'acp_status',
        status: 'error',
        message: err?.message || 'ACP 初始化失败',
      });
    });
  }

  hasRunningSession() {
    for (const s of this.sessions.values()) {
      if (s.running) return true;
    }
    return false;
  }

  async recycleIfIdle() {
    if (this.hasRunningSession()) {
      return false;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this._cleanupProcess(new Error('应用新的模型配置'));
    await this.ensureInitialized();
    return true;
  }

  shutdown() {
    this.shuttingDown = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this._cleanupProcess(new Error('服务正在关闭'));
  }

  emitEvent(event) {
    this.emit('event', event);
  }

  _spawnProcess() {
    if (this.proc) return;
    this.buffer = '';
    const proc = spawn('agy', ['acp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: getAgyEnv(),
    });
    this.proc = proc;

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => this._onStdout(chunk));

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', () => {
      // Suppress verbose stderr noise; ACP communicates structured errors on stdout.
    });

    proc.on('error', (err) => {
      if (this.proc !== proc) return;
      this._handleExit(new Error(`无法启动 agy acp：${err.message}`));
    });

    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return;
      if (!this.shuttingDown) {
        console.error(`[ACP] 进程退出 code=${code} signal=${signal}`);
      }
      this._handleExit(new Error(`agy acp 已退出 (code=${code}, signal=${signal})`));
    });
  }

  _cleanupProcess(reason) {
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
    this.initPromise = null;
    this.buffer = '';

    for (const [id, pending] of this.pendingRpcs.entries()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(reason);
      this.pendingRpcs.delete(id);
    }

    // Reset live session states so next load fetches fresh state from the new process
    this.sessions.clear();
    this.loadingPromises.clear();

    if (proc && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }

  _handleExit(reason) {
    if (!this.proc && !this.pendingRpcs.size) return;
    this._cleanupProcess(reason);

    if (!this.shuttingDown) {
      this.emitEvent({
        type: 'acp_status',
        status: 'restarting',
        message: '后台 AI 引擎已重启，正在恢复连接…',
      });
      if (!this.restartTimer) {
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.shuttingDown) {
            this.ensureInitialized().catch(() => {
              // Will retry on next RPC call
            });
          }
        }, 1500);
      }
    }
  }

  _sendRaw(obj) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error('ACP 进程未就绪');
    }
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  _sendRpc(method, params, timeoutMs = METADATA_RPC_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!this.proc) {
        reject(new Error('ACP 进程未启动'));
        return;
      }
      const id = this.nextRpcId++;
      let timer = null;
      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pendingRpcs.delete(id);
          reject(new Error(`请求 ${method} 超时`));
        }, timeoutMs);
      }
      this.pendingRpcs.set(id, { resolve, reject, timer, method });
      try {
        this._sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pendingRpcs.delete(id);
        reject(err);
      }
    });
  }

  _sendNotification(method, params) {
    try {
      this._sendRaw({ jsonrpc: '2.0', method, params });
    } catch {
      // Best effort
    }
  }

  _sendResponse(id, result) {
    try {
      this._sendRaw({ jsonrpc: '2.0', id, result });
    } catch {
      // Best effort
    }
  }

  async ensureInitialized() {
    if (this.initialized && this.proc) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      this._spawnProcess();
      try {
        await this._sendRpc(
          'initialize',
          { protocolVersion: 1, clientCapabilities: {} },
          METADATA_RPC_TIMEOUT_MS
        );
      } catch (err) {
        console.error('[ACP] 初始化失败：', err?.message || err);
        this._cleanupProcess(err);
        throw err;
      }
      this.initialized = true;
      console.log('[ACP] 初始化成功');
      this.emitEvent({
        type: 'acp_status',
        status: 'connected',
        message: '已连接',
      });
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  _onStdout(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        continue;
      }
      this._handleMessage(msg);
    }
  }

  _handleMessage(msg) {
    // 1. Response to our outgoing request
    if (msg.id !== undefined && msg.method === undefined) {
      const pending = this.pendingRpcs.get(msg.id);
      if (!pending) return;
      this.pendingRpcs.delete(msg.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || JSON.stringify(msg.error));
        err.code = msg.error.code;
        err.data = msg.error.data;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // 2. Incoming request from ACP server (e.g., session/request_permission)
    if (msg.id !== undefined && msg.method) {
      if (msg.method === 'session/request_permission') {
        this._handlePermissionRequest(msg.id, msg.params || {});
      } else {
        this._sendRaw({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: `Unsupported client method: ${msg.method}` },
        });
      }
      return;
    }

    // 3. Notification from ACP server
    if (msg.method === 'session/update') {
      this._handleSessionUpdate(msg.params || {});
    }
  }

  _getOrCreateSessionEntry(sessionId, defaults = {}) {
    let entry = this.sessions.get(sessionId);
    if (!entry) {
      entry = {
        sessionId,
        cwd: defaults.cwd || DEFAULT_CWD,
        title: defaults.title || '',
        models: defaults.models || null,
        modes: defaults.modes || null,
        configOptions: defaults.configOptions || [],
        running: false,
        loading: false,
        autoApprove: false,
        messages: [],
        pendingPermissions: new Map(),
        turnTracker: null,
      };
      this.sessions.set(sessionId, entry);
    }
    return entry;
  }

  _ensureLastAssistantMessage(entry) {
    const last = entry.messages[entry.messages.length - 1];
    if (last && last.role === 'assistant') return last;
    const msg = {
      id: makeId('asst'),
      role: 'assistant',
      parts: [],
      ts: new Date().toISOString(),
    };
    entry.messages.push(msg);
    return msg;
  }

  _appendTextToPart(entry, partType, text) {
    if (!text) return;
    const msg = this._ensureLastAssistantMessage(entry);
    const lastPart = msg.parts[msg.parts.length - 1];
    if (lastPart && lastPart.type === partType) {
      lastPart.text += text;
    } else {
      msg.parts.push({ type: partType, text });
    }
  }

  _upsertToolCall(entry, update) {
    const msg = this._ensureLastAssistantMessage(entry);
    const toolCallId = update.toolCallId || makeId('tool');
    let toolPart = null;
    for (let i = msg.parts.length - 1; i >= 0; i--) {
      if (msg.parts[i].type === 'tool' && msg.parts[i].toolCallId === toolCallId) {
        toolPart = msg.parts[i];
        break;
      }
    }
    if (!toolPart) {
      // Also search earlier assistant messages in case it spanned
      for (let m = entry.messages.length - 2; m >= 0 && !toolPart; m--) {
        const prev = entry.messages[m];
        if (prev.role !== 'assistant') break;
        for (let i = prev.parts.length - 1; i >= 0; i--) {
          if (prev.parts[i].type === 'tool' && prev.parts[i].toolCallId === toolCallId) {
            toolPart = prev.parts[i];
            break;
          }
        }
      }
    }

    if (!toolPart) {
      toolPart = {
        type: 'tool',
        toolCallId,
        name: update.name || '',
        title: update.title || update.name || '工具调用',
        kind: update.kind || '',
        status: update.status || 'in_progress',
        rawInput: update.rawInput ?? update.args ?? null,
        rawOutput: update.rawOutput ?? null,
        locations: update.locations || [],
      };
      msg.parts.push(toolPart);
    } else {
      if (update.name !== undefined) toolPart.name = update.name;
      if (update.title !== undefined) toolPart.title = update.title;
      if (update.kind !== undefined) toolPart.kind = update.kind;
      if (update.status !== undefined) toolPart.status = update.status;
      if (update.rawInput !== undefined) toolPart.rawInput = update.rawInput;
      else if (update.args !== undefined && toolPart.rawInput == null) toolPart.rawInput = update.args;
      if (update.rawOutput !== undefined) toolPart.rawOutput = update.rawOutput;
      if (update.content !== undefined && toolPart.rawOutput == null) {
        toolPart.rawOutput = update.content;
      }
      if (update.locations !== undefined) toolPart.locations = update.locations;
    }
    return toolPart;
  }

  _extractChunkText(content) {
    if (!content) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('');
    }
    if (typeof content.text === 'string') return content.text;
    return '';
  }

  _handleSessionUpdate(params) {
    const sessionId = params.sessionId;
    const update = params.update;
    if (!sessionId || !update) return;

    const entry = this._getOrCreateSessionEntry(sessionId);
    const type = update.sessionUpdate;

    switch (type) {
      case 'user_message_chunk': {
        const text = this._extractChunkText(update.content);
        if (!text) break;
        const last = entry.messages[entry.messages.length - 1];
        if (last && last.role === 'user' && entry.loading) {
          // Only coalesce during replay loading
          last.text += text;
        } else if (last && last.role === 'user' && !entry.running) {
          last.text += text;
        } else {
          entry.messages.push({
            id: makeId('user'),
            role: 'user',
            text,
            ts: new Date().toISOString(),
          });
        }
        break;
      }
      case 'agent_thought_chunk': {
        const text = this._extractChunkText(update.content);
        this._appendTextToPart(entry, 'thought', text);
        if (!entry.loading && entry.turnTracker) {
          if (!entry.turnTracker.firstTokenAt) entry.turnTracker.firstTokenAt = Date.now();
          entry.turnTracker.outputChars += text.length;
        }
        break;
      }
      case 'agent_message_chunk': {
        const text = this._extractChunkText(update.content);
        this._appendTextToPart(entry, 'text', text);
        if (!entry.loading && entry.turnTracker) {
          if (!entry.turnTracker.firstTokenAt) entry.turnTracker.firstTokenAt = Date.now();
          entry.turnTracker.outputChars += text.length;
        }
        break;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const part = this._upsertToolCall(entry, update);
        if (!entry.loading && entry.turnTracker && part?.toolCallId) {
          const st = String(part.status || '');
          if (st === 'in_progress' || st === 'pending') {
            if (!entry.turnTracker.toolStarts.has(part.toolCallId)) {
              entry.turnTracker.toolStarts.set(part.toolCallId, Date.now());
            }
          } else if (st === 'completed' || st === 'failed') {
            const started = entry.turnTracker.toolStarts.get(part.toolCallId);
            if (started) {
              entry.turnTracker.toolDurationMs += Math.max(0, Date.now() - started);
              entry.turnTracker.toolStarts.delete(part.toolCallId);
            }
          }
        }
        break;
      }
      case 'plan': {
        const msg = this._ensureLastAssistantMessage(entry);
        const existingIdx = msg.parts.findIndex((p) => p.type === 'plan');
        const planPart = { type: 'plan', entries: update.entries || [] };
        if (existingIdx >= 0) msg.parts[existingIdx] = planPart;
        else msg.parts.push(planPart);
        break;
      }
      case 'config_option_update': {
        if (Array.isArray(update.configOptions)) {
          entry.configOptions = update.configOptions;
        }
        break;
      }
      case 'current_mode_update': {
        if (update.currentModeId) {
          if (entry.modes) entry.modes.currentModeId = update.currentModeId;
          const modeOpt = entry.configOptions.find((o) => o.id === 'mode');
          if (modeOpt) modeOpt.currentValue = update.currentModeId;
        }
        break;
      }
      case 'session_info_update': {
        if (update.title) entry.title = update.title;
        break;
      }
      default: {
        if (!entry.loading && entry.turnTracker) {
          const u = extractUsageFromPayload(update);
          if (u) entry.turnTracker.streamedUsage = u;
        }
        break;
      }
    }

    if (!entry.loading) {
      this.emitEvent({
        type: 'session_update',
        sessionId,
        update,
      });
    }
  }

  _handlePermissionRequest(rpcId, params) {
    const sessionId = params.sessionId;
    const toolCall = params.toolCall || {};
    const options = Array.isArray(params.options) ? params.options : [];
    const requestId = String(rpcId);
    const entry = this._getOrCreateSessionEntry(sessionId);

    if (entry.autoApprove && options.length > 0) {
      const selected =
        options.find((o) => o.kind === 'allow_once') ||
        options.find((o) => String(o.kind || '').includes('allow')) ||
        options[0];
      this._sendResponse(rpcId, {
        outcome: { outcome: 'selected', optionId: selected.optionId },
      });
      this.emitEvent({
        type: 'permission_auto_approved',
        sessionId,
        toolCall,
        option: selected,
      });
      return;
    }

    const record = {
      requestId,
      rpcId,
      toolCall,
      options,
      createdAt: new Date().toISOString(),
    };
    entry.pendingPermissions.set(requestId, record);

    this.emitEvent({
      type: 'permission_request',
      sessionId,
      requestId,
      toolCall,
      options,
      createdAt: record.createdAt,
    });
  }

  getSessionStats(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (!entry) return null;
    return buildSessionStatsView(entry, this.tier);
  }

  _serializeSession(entry) {
    return {
      sessionId: entry.sessionId,
      cwd: entry.cwd,
      title: entry.title,
      models: entry.models,
      modes: entry.modes,
      configOptions: entry.configOptions,
      running: entry.running,
      autoApprove: entry.autoApprove,
      messages: entry.messages,
      stats: buildSessionStatsView(entry, this.tier),
      pendingPermissions: [...entry.pendingPermissions.values()].map((p) => ({
        requestId: p.requestId,
        toolCall: p.toolCall,
        options: p.options,
        createdAt: p.createdAt,
      })),
    };
  }

  async listSessions() {
    await this.ensureInitialized();
    const res = await this._sendRpc('session/list', {}, METADATA_RPC_TIMEOUT_MS);
    const rawSessions = Array.isArray(res?.sessions) ? res.sessions : [];
    return rawSessions.map((s) => {
      const live = this.sessions.get(s.sessionId);
      return {
        sessionId: s.sessionId,
        cwd: s.cwd || live?.cwd || DEFAULT_CWD,
        title: s.title || live?.title || '',
        updatedAt: s.updatedAt || '',
        running: Boolean(live?.running),
        pendingCount: live ? live.pendingPermissions.size : 0,
      };
    });
  }

  async createSession(cwd = DEFAULT_CWD) {
    await this.ensureInitialized();
    const res = await this._sendRpc(
      'session/new',
      { cwd, mcpServers: [] },
      METADATA_RPC_TIMEOUT_MS
    );
    const sessionId = res.sessionId;
    const entry = this._getOrCreateSessionEntry(sessionId, {
      cwd,
      title: '新对话',
      models: res.models || null,
      modes: res.modes || null,
      configOptions: res.configOptions || [],
    });
    entry.cwd = cwd;
    entry.models = res.models || entry.models;
    entry.modes = res.modes || entry.modes;
    entry.configOptions = res.configOptions || entry.configOptions;
    if (res._meta?.antigravity?.tier) this.tier = res._meta.antigravity.tier;

    // Apply default Orchestrator mode for newly created sessions when enabled
    const prefs = readWebosPrefs();
    if (prefs.defaultNewChatOrchestrator && readModelProvider() === 'account') {
      const modelOpt = (entry.configOptions || []).find((o) => o.id === 'model');
      const opts = Array.isArray(modelOpt?.options) ? modelOpt.options : [];
      const preferred =
        opts.find((o) => o.value === 'gemini-pro-orchestrator-neon') ||
        opts.find((o) => String(o.value || '').toLowerCase().includes('orchestrator'));
      if (preferred && modelOpt?.currentValue !== preferred.value) {
        try {
          await this.setConfigOption(sessionId, 'model', preferred.value);
        } catch (err) {
          console.error(`[ACP] 新建对话默认切换 Orchestrator 失败：${err?.message || err}`);
        }
      }
    }

    this.emitEvent({
      type: 'session_state',
      sessionId,
      running: entry.running,
      autoApprove: entry.autoApprove,
    });

    return this._serializeSession(entry);
  }

  async getOrLoadSession(sessionId, cwd) {
    await this.ensureInitialized();
    const existing = this.sessions.get(sessionId);
    if (existing && !existing.loading && existing.configOptions.length > 0) {
      return this._serializeSession(existing);
    }

    if (this.loadingPromises.has(sessionId)) {
      return this.loadingPromises.get(sessionId);
    }

    const loadPromise = (async () => {
      let targetCwd = cwd || existing?.cwd || '';
      if (!targetCwd) {
        try {
          const list = await this.listSessions();
          const found = list.find((s) => s.sessionId === sessionId);
          if (found?.cwd) targetCwd = found.cwd;
        } catch {
          // fallback below
        }
      }
      if (!targetCwd) targetCwd = DEFAULT_CWD;

      const entry = this._getOrCreateSessionEntry(sessionId, { cwd: targetCwd });
      entry.cwd = targetCwd;
      entry.loading = true;
      entry.messages = [];

      try {
        const res = await this._sendRpc(
          'session/load',
          { sessionId, cwd: targetCwd, mcpServers: [] },
          METADATA_RPC_TIMEOUT_MS
        );
        entry.models = res.models || entry.models;
        entry.modes = res.modes || entry.modes;
        entry.configOptions = res.configOptions || entry.configOptions;
        if (res._meta?.antigravity?.tier) this.tier = res._meta.antigravity.tier;
        if (res.title) entry.title = res.title;
        return this._serializeSession(entry);
      } catch (err) {
        if (entry.messages.length === 0 && !entry.running) {
          this.sessions.delete(sessionId);
        }
        throw err;
      } finally {
        entry.loading = false;
      }
    })().finally(() => {
      this.loadingPromises.delete(sessionId);
    });

    this.loadingPromises.set(sessionId, loadPromise);
    return loadPromise;
  }

  async sendPrompt(sessionId, text, cwd) {
    let entry = this.sessions.get(sessionId);
    if (!entry || entry.loading || entry.configOptions.length === 0) {
      await this.getOrLoadSession(sessionId, cwd);
      entry = this.sessions.get(sessionId);
    }
    if (!entry) {
      throw new Error('对话加载失败，请刷新页面后重试。');
    }
    if (entry.running) {
      throw new Error('当前对话正在执行中，请先等待完成或点击停止。');
    }

    entry.running = true;
    entry.turnTracker = {
      startedAt: Date.now(),
      firstTokenAt: null,
      outputChars: 0,
      toolStarts: new Map(),
      toolDurationMs: 0,
      streamedUsage: null,
    };
    entry.messages.push({
      id: makeId('user'),
      role: 'user',
      text,
      ts: new Date().toISOString(),
    });

    this.emitEvent({
      type: 'session_state',
      sessionId,
      running: true,
      autoApprove: entry.autoApprove,
    });

    // Run turn asynchronously without a short timeout
    this.ensureInitialized()
      .then(() =>
        this._sendRpc(
          'session/prompt',
          {
            sessionId,
            prompt: [{ type: 'text', text }],
          },
          0
        )
      )
      .then((result) => {
        entry.running = false;
        const tracker = entry.turnTracker;
        entry.turnTracker = null;
        if (tracker) {
          const now = Date.now();
          for (const started of tracker.toolStarts.values()) {
            tracker.toolDurationMs += Math.max(0, now - started);
          }
          const totalMs = Math.max(100, now - tracker.startedAt);
          const ttftMs = tracker.firstTokenAt ? Math.max(50, tracker.firstTokenAt - tracker.startedAt) : totalMs;
          const toolTimeMs = Math.min(totalMs, tracker.toolDurationMs);
          const modelTimeMs = Math.max(100, totalMs - toolTimeMs);
          const modelOpt = (entry.configOptions || []).find((o) => o.id === 'model');
          const modelName = modelOpt?.currentValue || entry.models?.currentModelId || '';
          const usageObj = extractUsageFromPayload(result) || tracker.streamedUsage;
          recordTurnStats(sessionId, {
            model: modelName,
            usage: usageObj,
            outputChars: tracker.outputChars,
            modelTimeMs,
            toolTimeMs,
            ttftMs,
          });
        }
        const statsView = buildSessionStatsView(entry, this.tier);
        this.emitEvent({
          type: 'session_stats',
          sessionId,
          stats: statsView,
        });
        this.emitEvent({
          type: 'turn_complete',
          sessionId,
          stopReason: result?.stopReason || 'end_turn',
          usage: result?.usage || null,
        });
        this.emitEvent({
          type: 'session_state',
          sessionId,
          running: false,
          autoApprove: entry.autoApprove,
        });
      })
      .catch((err) => {
        entry.running = false;
        entry.turnTracker = null;
        this.emitEvent({
          type: 'turn_complete',
          sessionId,
          error: err?.message || '执行失败',
        });
        this.emitEvent({
          type: 'session_state',
          sessionId,
          running: false,
          autoApprove: entry.autoApprove,
        });
      });
  }

  cancelTurn(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;

    // Cancel any pending permission requests so ACP does not stay blocked
    for (const [requestId, record] of entry.pendingPermissions.entries()) {
      this._sendResponse(record.rpcId, {
        outcome: { outcome: 'cancelled' },
      });
      entry.pendingPermissions.delete(requestId);
      this.emitEvent({
        type: 'permission_resolved',
        sessionId,
        requestId,
        cancelled: true,
      });
    }

    this._sendNotification('session/cancel', { sessionId });
  }

  respondPermission(sessionId, requestId, { optionId, cancelled }) {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new Error('对话不存在或已重置。');
    const record = entry.pendingPermissions.get(String(requestId));
    if (!record) throw new Error('该确认请求已过期或已处理。');

    entry.pendingPermissions.delete(String(requestId));

    if (cancelled) {
      this._sendResponse(record.rpcId, {
        outcome: { outcome: 'cancelled' },
      });
    } else {
      this._sendResponse(record.rpcId, {
        outcome: { outcome: 'selected', optionId },
      });
    }

    this.emitEvent({
      type: 'permission_resolved',
      sessionId,
      requestId: String(requestId),
      optionId: optionId || null,
      cancelled: Boolean(cancelled),
    });
  }

  async setAutoApprove(sessionId, enabled, cwd) {
    let entry = this.sessions.get(sessionId);
    if (!entry) {
      await this.getOrLoadSession(sessionId, cwd);
      entry = this.sessions.get(sessionId);
    }
    if (!entry) throw new Error('对话尚未加载。');
    entry.autoApprove = Boolean(enabled);
    this.emitEvent({
      type: 'session_state',
      sessionId,
      running: entry.running,
      autoApprove: entry.autoApprove,
    });
    return { autoApprove: entry.autoApprove };
  }

  async setConfigOption(sessionId, configId, value, cwd) {
    await this.ensureInitialized();
    let entry = this.sessions.get(sessionId);
    if (!entry) {
      await this.getOrLoadSession(sessionId, cwd);
      entry = this.sessions.get(sessionId);
    }
    if (!entry) throw new Error('对话尚未加载。');

    let res;
    try {
      res = await this._sendRpc(
        'session/set_config_option',
        { sessionId, configId, value },
        METADATA_RPC_TIMEOUT_MS
      );
    } catch (err) {
      if (configId === 'mode') {
        res = await this._sendRpc(
          'session/set_mode',
          { sessionId, modeId: value },
          METADATA_RPC_TIMEOUT_MS
        );
      } else if (configId === 'model') {
        res = await this._sendRpc(
          'session/set_model',
          { sessionId, modelId: value },
          METADATA_RPC_TIMEOUT_MS
        );
      } else {
        throw err;
      }
    }

    if (Array.isArray(res?.configOptions)) {
      entry.configOptions = res.configOptions;
    } else {
      const opt = entry.configOptions.find((o) => o.id === configId);
      if (opt) opt.currentValue = value;
    }
    if (res?.modes) entry.modes = res.modes;
    else if (configId === 'mode' && entry.modes) entry.modes.currentModeId = value;
    if (res?.models) entry.models = res.models;
    else if (configId === 'model' && entry.models) entry.models.currentModelId = value;

    this.emitEvent({
      type: 'session_config',
      sessionId,
      configOptions: entry.configOptions,
      models: entry.models,
      modes: entry.modes,
    });

    return {
      configOptions: entry.configOptions,
      models: entry.models,
      modes: entry.modes,
    };
  }
}
