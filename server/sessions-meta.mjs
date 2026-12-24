import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, DEFAULT_CWD, getAgyBaseEnv } from './config.mjs';

const META_FILE = path.join(DATA_DIR, 'sessions-meta.json');
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function getAgyEnv() {
  return getAgyBaseEnv();
}

export function isValidSessionId(sessionId) {
  return typeof sessionId === 'string' && SAFE_SESSION_ID_RE.test(sessionId);
}

export function getAllMeta() {
  try {
    if (!fs.existsSync(META_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllMeta(map) {
  ensureDataDir();
  fs.writeFileSync(META_FILE, JSON.stringify(map, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(META_FILE, 0o600);
  } catch {
    // best effort
  }
}

export function getMeta(sessionId) {
  const all = getAllMeta();
  return all[sessionId] || { customTitle: '', pinned: false };
}

export function updateMeta(sessionId, patch = {}) {
  if (!isValidSessionId(sessionId)) {
    throw new Error('无效的对话 ID。');
  }
  const all = getAllMeta();
  const cur = all[sessionId] || { customTitle: '', pinned: false };

  if (patch.customTitle !== undefined) {
    cur.customTitle = String(patch.customTitle).trim().slice(0, 120);
  }
  if (patch.pinned !== undefined) {
    cur.pinned = Boolean(patch.pinned);
  }
  cur.updatedAt = new Date().toISOString();

  if (!cur.customTitle && !cur.pinned) {
    delete all[sessionId];
  } else {
    all[sessionId] = cur;
  }
  writeAllMeta(all);
  return { customTitle: cur.customTitle || '', pinned: Boolean(cur.pinned) };
}

export function deleteMeta(sessionId) {
  const all = getAllMeta();
  if (all[sessionId]) {
    delete all[sessionId];
    writeAllMeta(all);
  }
}

export function deleteConversationOnDisk(sessionId) {
  if (!isValidSessionId(sessionId)) {
    return Promise.reject(new Error('无效的对话 ID。'));
  }
  return new Promise((resolve, reject) => {
    execFile(
      'agy',
      ['conversations', 'clean', '--yes', sessionId],
      {
        timeout: 15000,
        maxBuffer: 512 * 1024,
        env: getAgyEnv(),
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || stdout || err.message || '删除对话失败').trim();
          reject(new Error(`删除对话失败：${msg}`));
          return;
        }
        deleteMeta(sessionId);
        resolve({ ok: true, output: (stdout || '').trim() });
      }
    );
  });
}

export function formatSessionMarkdown(session, displayTitle = '') {
  const title = displayTitle || session.customTitle || session.title || '未命名对话';
  const lines = [
    `# ${title}`,
    '',
    `- 对话 ID：\`${session.sessionId}\``,
    `- 工作目录：\`${session.cwd || DEFAULT_CWD}\``,
    `- 导出时间：${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`,
    '',
    '---',
    '',
  ];

  const messages = Array.isArray(session.messages) ? session.messages : [];
  for (const m of messages) {
    if (m.role === 'user') {
      lines.push('## 用户');
      lines.push('');
      lines.push((m.text || '').trim());
      lines.push('');
      continue;
    }
    if (m.role === 'assistant') {
      lines.push('## AI 助手');
      lines.push('');
      const parts = Array.isArray(m.parts) ? m.parts : [];
      for (const p of parts) {
        if (p.type === 'text' && p.text) {
          lines.push(p.text.trim());
          lines.push('');
        } else if (p.type === 'tool') {
          const toolLabel = p.title || p.name || '工具调用';
          lines.push(`> [工具] ${toolLabel} (${p.status || 'completed'})`);
          lines.push('');
        }
      }
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}
