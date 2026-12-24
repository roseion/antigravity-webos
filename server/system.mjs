import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { MONITOR_SERVICES, getAgyBaseEnv } from './config.mjs';

const TOOLS_CACHE_TTL_MS = 30 * 1000;
let toolsCache = null;
let toolsCachedAt = 0;

function stripAnsi(str) {
  return String(str || '')
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B\][^\x07]*\x07/g, '');
}

function getAgyEnv() {
  return getAgyBaseEnv();
}

function runCmd(cmd, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer: 512 * 1024, env: getAgyEnv() },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: stripAnsi(stdout || '').trim(),
          stderr: stripAnsi(stderr || '').trim(),
        });
      }
    );
  });
}

function readMemoryInfo() {
  const totalBytes = os.totalmem();
  let availableBytes = os.freemem();
  try {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8');
    const mAvail = raw.match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (mAvail) {
      availableBytes = Number(mAvail[1]) * 1024;
    }
  } catch {
    // fallback to os.freemem
  }
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
  return { totalBytes, usedBytes, availableBytes, usedPercent };
}

async function readRootDisk() {
  const res = await runCmd('df', ['-B1', '/'], 5000);
  if (!res.ok || !res.stdout) return null;
  const lines = res.stdout.split('\n').filter(Boolean);
  if (lines.length < 2) return null;
  const cols = lines[lines.length - 1].trim().split(/\s+/);
  if (cols.length < 5) return null;
  const totalBytes = Number(cols[1]);
  const usedBytes = Number(cols[2]);
  const availableBytes = Number(cols[3]);
  const usedPercent = Number(String(cols[4]).replace('%', ''));
  return {
    totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
    usedBytes: Number.isFinite(usedBytes) ? usedBytes : 0,
    availableBytes: Number.isFinite(availableBytes) ? availableBytes : 0,
    usedPercent: Number.isFinite(usedPercent) ? usedPercent : 0,
  };
}

async function checkService(name, userScope = false) {
  const args = userScope ? ['--user', 'is-active', name] : ['is-active', name];
  const res = await runCmd('systemctl', args, 5000);
  const status = res.stdout || (res.ok ? 'active' : 'unknown');
  return { name, status, active: status === 'active' };
}

const KNOWN_SVC_LABELS = {
  caddy: 'HTTPS 代理 (caddy)',
  nginx: '反向代理 (nginx)',
  ttyd: '网页终端 (ttyd)',
};

export async function getSystemStatus() {
  const extraNames = MONITOR_SERVICES.length > 0 ? MONITOR_SERVICES : ['caddy', 'nginx'];
  const [disk, webosSvc, ...extraSvcs] = await Promise.all([
    readRootDisk(),
    checkService('webos.service', true),
    ...extraNames.map((name) => checkService(name, false)),
  ]);

  const services = [{ label: 'WebOS 控制台 (webos)', ...webosSvc }];
  for (const svc of extraSvcs) {
    // If auto-probing default proxies (no explicit MONITOR_SERVICES), only show services that exist/active
    if (MONITOR_SERVICES.length === 0 && !svc.active) continue;
    services.push({
      label: KNOWN_SVC_LABELS[svc.name] || `系统服务 (${svc.name})`,
      ...svc,
    });
  }

  return {
    hostname: os.hostname(),
    uptimeSec: Math.floor(os.uptime()),
    webosUptimeSec: Math.floor(process.uptime()),
    cpuCount: os.cpus().length,
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    memory: readMemoryInfo(),
    disk,
    services,
    checkedAt: new Date().toISOString(),
  };
}

export async function getAgyTools(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && toolsCache && now - toolsCachedAt < TOOLS_CACHE_TTL_MS) {
    return { ...toolsCache, fromCache: true };
  }

  const [pluginsRes, mcpRes] = await Promise.all([
    runCmd('agy', ['plugin', 'list'], 15000),
    runCmd('agy', ['mcp', 'list'], 15000),
  ]);

  const data = {
    pluginsRaw: pluginsRes.stdout || pluginsRes.stderr || '暂无插件信息',
    mcpRaw: mcpRes.stdout || mcpRes.stderr || '暂无 MCP 服务配置',
    fetchedAt: new Date().toISOString(),
  };

  toolsCache = data;
  toolsCachedAt = Date.now();
  return { ...data, fromCache: false };
}
