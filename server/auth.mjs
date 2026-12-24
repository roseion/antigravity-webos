import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';

const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const COOKIE_NAME = 'webos_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const MAX_LOGIN_FAILURES = 5;
const LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes

// In-memory rate limiter keyed by client IP
const loginAttempts = new Map();

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  try {
    fs.chmodSync(DATA_DIR, 0o700);
  } catch {
    // Best effort
  }
}

function readAuthData() {
  try {
    if (!fs.existsSync(AUTH_FILE)) return null;
    const raw = fs.readFileSync(AUTH_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (
      data &&
      typeof data.passwordHash === 'string' &&
      typeof data.salt === 'string' &&
      typeof data.cookieSecret === 'string'
    ) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

export function isConfigured() {
  return readAuthData() !== null;
}

export function setPassword(plainPassword) {
  if (typeof plainPassword !== 'string' || plainPassword.length < 6) {
    throw new Error('密码长度至少需要 6 个字符。');
  }
  ensureDataDir();
  const existing = readAuthData();
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
  const cookieSecret = existing?.cookieSecret || crypto.randomBytes(32).toString('hex');

  const payload = {
    passwordHash: hash,
    salt,
    cookieSecret,
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(AUTH_FILE, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(AUTH_FILE, 0o600);
  } catch {
    // Best effort
  }
}

export function verifyPassword(plainPassword) {
  if (typeof plainPassword !== 'string' || !plainPassword) return false;
  const auth = readAuthData();
  if (!auth) return false;

  const derived = crypto.scryptSync(plainPassword, auth.salt, 64);
  const stored = Buffer.from(auth.passwordHash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function signToken(payloadObj, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    return typeof payload.exp === 'number' && payload.exp > now;
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function getAuthRequestState(req) {
  const auth = readAuthData();
  if (!auth) {
    return { configured: false, authenticated: false };
  }
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[COOKIE_NAME];
  const authenticated = verifyToken(token, auth.cookieSecret);
  return { configured: true, authenticated };
}

function isSecureRequest(req) {
  const xfProto = req.headers?.['x-forwarded-proto'];
  if (typeof xfProto === 'string') {
    return xfProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

export function createSessionCookie(req) {
  const auth = readAuthData();
  if (!auth) throw new Error('尚未配置访问密码。');
  const now = Math.floor(Date.now() / 1000);
  const token = signToken({ iat: now, exp: now + SESSION_TTL_SECONDS }, auth.cookieSecret);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function clearSessionCookie(req) {
  const parts = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function getClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function checkRateLimit(ip) {
  const rec = loginAttempts.get(ip);
  if (!rec) return { allowed: true, retryAfterSec: 0 };
  const now = Date.now();
  if (rec.lockedUntil && rec.lockedUntil > now) {
    const retryAfterSec = Math.ceil((rec.lockedUntil - now) / 1000);
    return { allowed: false, retryAfterSec };
  }
  if (rec.lockedUntil && rec.lockedUntil <= now) {
    loginAttempts.delete(ip);
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginFailure(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  if (rec.lockedUntil && rec.lockedUntil <= now) {
    rec.count = 0;
    rec.lockedUntil = 0;
  }
  rec.count += 1;
  if (rec.count >= MAX_LOGIN_FAILURES) {
    rec.lockedUntil = now + LOCKOUT_MS;
  }
  loginAttempts.set(ip, rec);
  const remaining = Math.max(0, MAX_LOGIN_FAILURES - rec.count);
  return {
    locked: rec.lockedUntil > now,
    retryAfterSec: rec.lockedUntil > now ? Math.ceil((rec.lockedUntil - now) / 1000) : 0,
    remainingAttempts: remaining,
  };
}

export function clearLoginFailure(ip) {
  loginAttempts.delete(ip);
}
