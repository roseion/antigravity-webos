import { execFile } from 'node:child_process';
import { getAgyBaseEnv } from './config.mjs';

function stripAnsi(str) {
  return String(str || '')
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B\][^\x07]*\x07/g, '');
}

function cleanOutputLines(raw) {
  return stripAnsi(raw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[IWEF]\d{4}\s+\d{2}:\d{2}:\d{2}/.test(l));
}

function runRemoteControl(args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    execFile(
      'agy',
      ['remote-control', ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        env: getAgyBaseEnv(),
      },
      (err, stdout, stderr) => {
        const combined = [stdout, stderr].filter(Boolean).join('\n');
        if (err) {
          const lines = cleanOutputLines(combined);
          reject(new Error(lines.join(' ') || err.message || '执行 remote-control 命令失败'));
          return;
        }
        resolve(combined);
      }
    );
  });
}

function parseStatusOutput(raw) {
  const lines = cleanOutputLines(raw);
  let status = 'inactive';
  let activeSince = '';
  let instanceName = '';
  let signedInAs = '';

  for (const line of lines) {
    const mStatus = line.match(/^Daemon status:\s*(.+)$/i);
    if (mStatus) {
      status = mStatus[1].trim().toLowerCase();
      continue;
    }
    const mSince = line.match(/^Active since:\s*(.+)$/i);
    if (mSince) {
      activeSince = mSince[1].trim();
      continue;
    }
    const mName = line.match(/^Instance name:\s*(.+)$/i);
    if (mName) {
      const val = mName[1].trim();
      if (!val.toLowerCase().startsWith('not assigned')) {
        instanceName = val.replace(/\s*\(find it at .*\)\s*$/i, '').trim();
      }
      continue;
    }
    const mSigned = line.match(/^Signed in as:\s*(.+)$/i);
    if (mSigned) {
      signedInAs = mSigned[1].trim();
    }
  }

  return {
    active: status === 'active',
    status,
    activeSince,
    instanceName,
    signedInAs,
    dashboardUrl: 'https://antigravity.google.com',
    raw: lines.join('\n'),
  };
}

export async function getRemoteControlStatus() {
  const raw = await runRemoteControl(['status'], 15000);
  return parseStatusOutput(raw);
}

export async function startRemoteControl(rawName = '') {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (name.length > 64) {
    const err = new Error('设备名称不能超过 64 个字符。');
    err.statusCode = 400;
    throw err;
  }
  if (name && (/[\r\n\0]/.test(name) || name.startsWith('-'))) {
    const err = new Error('设备名称不能以横线开头，也不能包含换行或非法控制字符。');
    err.statusCode = 400;
    throw err;
  }

  const args = ['start'];
  if (name) {
    args.push('--name', name);
  }
  await runRemoteControl(args, 25000);
  await new Promise((r) => setTimeout(r, 800));
  return getRemoteControlStatus();
}

export async function stopRemoteControl() {
  await runRemoteControl(['stop'], 20000);
  await new Promise((r) => setTimeout(r, 500));
  return getRemoteControlStatus();
}
