/**
 * 零依赖流式 ZIP32 打包引擎与统一安全防护模块（Node 22 原生 zlib.crc32 + deflateRaw）
 * - Bit 3 (Data Descriptor) 流式输出，零磁盘临时文件、极低内存占用
 * - Bit 11 (UTF-8 文件名)，Windows / macOS / 手机解压中文名不乱码
 * - 智能压缩：已压缩格式 STORE (0)，文本/代码 DEFLATE (8, level 6) 省 GCP 出站流量
 * - 多层防护：realpath 越界校验、敏感密钥文件过滤、冗余目录跳过、数量/大小/深度/并发硬限制、一次性短时下载令牌
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const MAX_ZIP_FILES = 200;
export const MAX_ZIP_TOTAL_BYTES = 300 * 1024 * 1024; // 300 MB
export const MAX_ZIP_DEPTH = 10;
export const MAX_CONCURRENT_ZIPS = 2;
export const TICKET_TTL_MS = 60_000;
const MAX_PENDING_TICKETS = 32;

const STORE_EXTS = new Set([
  '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.zst', '.tar',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.ico', '.avif',
  '.mp4', '.mkv', '.mov', '.webm', '.avi', '.mp3', '.aac', '.m4a', '.ogg', '.flac', '.wav',
  '.pdf', '.docx', '.xlsx', '.pptx', '.woff', '.woff2', '.ttf', '.otf',
]);

export const DEFAULT_SKIP_DIRS = new Set([
  'node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', '.next', 'dist',
]);

export class ZipValidationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ZipValidationError';
    this.statusCode = statusCode;
  }
}

export function isSensitiveFileName(name) {
  const base = path.basename(String(name || '')).toLowerCase();
  if (!base) return true;
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (base === 'auth.json' || base === '.credentials.yaml') return true;
  if (base.endsWith('.pem') || base.endsWith('.key') || base.endsWith('.p12') || base.endsWith('.pfx')) return true;
  if (base.startsWith('id_rsa') || base.startsWith('id_ed25519')) return true;
  if (base.includes('credentials')) return true;
  if (base.includes('secret') && base.endsWith('.env')) return true;
  return false;
}

function shouldStore(fileName) {
  return STORE_EXTS.has(path.extname(String(fileName || '')).toLowerCase());
}

function dosDateTime(dateMs) {
  const d = new Date(dateMs || Date.now());
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function sanitizeArchivePath(rel) {
  return String(rel || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .join('/');
}

function resolveInsideRoot(realRoot, relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean === '.') {
    return { target: realRoot, rel: '' };
  }
  if (clean.includes('\0')) throw new ZipValidationError('路径包含非法空字节');
  const segs = clean.split('/').filter(Boolean);
  if (segs.some((s) => s === '.' || s === '..')) {
    throw new ZipValidationError('非法路径：禁止目录穿越');
  }
  const joined = path.resolve(realRoot, ...segs);
  if (joined !== realRoot && !joined.startsWith(realRoot + path.sep)) {
    throw new ZipValidationError('路径越界', 403);
  }
  let realTarget;
  try {
    realTarget = fs.realpathSync(joined);
  } catch {
    throw new ZipValidationError(`文件或目录不存在：${clean}`, 404);
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
    throw new ZipValidationError('符号链接越界，已拒绝', 403);
  }
  return { target: realTarget, rel: path.relative(realRoot, realTarget).replace(/\\/g, '/') };
}

export function collectZipEntries({
  rootDir,
  items,
  allowDirs = false,
  filterSensitive = false,
  skipDirs = DEFAULT_SKIP_DIRS,
} = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ZipValidationError('请至少勾选一个文件');
  }
  if (items.length > MAX_ZIP_FILES) {
    throw new ZipValidationError(`单次最多选择 ${MAX_ZIP_FILES} 项`);
  }

  let realRoot;
  try {
    realRoot = fs.realpathSync(rootDir);
  } catch {
    throw new ZipValidationError('根目录不存在或不可访问', 404);
  }

  const entries = [];
  const seenArchivePaths = new Set();
  let totalBytes = 0;

  const pushFile = (absPath, archiveRel, stat) => {
    const baseName = path.basename(absPath);
    if (filterSensitive && isSensitiveFileName(baseName)) return;
    const cleanArchive = sanitizeArchivePath(archiveRel || baseName);
    if (!cleanArchive || seenArchivePaths.has(cleanArchive)) return;
    if (entries.length >= MAX_ZIP_FILES) {
      throw new ZipValidationError(`打包文件数超过上限（最多 ${MAX_ZIP_FILES} 个）`, 400);
    }
    totalBytes += stat.size;
    if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new ZipValidationError(`打包总大小超过上限（最多 ${Math.round(MAX_ZIP_TOTAL_BYTES / (1024 * 1024))} MB）`, 413);
    }
    seenArchivePaths.add(cleanArchive);
    entries.push({
      absPath,
      archivePath: cleanArchive,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      store: shouldStore(baseName),
    });
  };

  const walkDir = (dirAbs, archivePrefix, depth) => {
    if (depth > MAX_ZIP_DEPTH) return;
    let dirents;
    try {
      dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      if (d.isDirectory() && skipDirs.has(d.name)) continue;
      const childAbs = path.join(dirAbs, d.name);
      let realChild;
      let stat;
      try {
        realChild = fs.realpathSync(childAbs);
        if (!realChild.startsWith(realRoot + path.sep)) continue;
        stat = fs.statSync(realChild);
      } catch {
        continue;
      }
      const nextRel = archivePrefix ? `${archivePrefix}/${d.name}` : d.name;
      if (stat.isDirectory()) {
        walkDir(realChild, nextRel, depth + 1);
      } else if (stat.isFile()) {
        pushFile(realChild, nextRel, stat);
      }
    }
  };

  for (const rawItem of items) {
    const item = String(rawItem || '').trim();
    if (!item) continue;
    if (!allowDirs && (item.includes('/') || item.includes('\\') || item === '.' || item === '..' || item.includes('\0'))) {
      throw new ZipValidationError(`非法文件名：${item}`);
    }
    const { target, rel } = resolveInsideRoot(realRoot, item);
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      throw new ZipValidationError(`无法读取：${item}`, 404);
    }
    if (stat.isFile()) {
      if (filterSensitive && isSensitiveFileName(path.basename(target))) {
        throw new ZipValidationError(`安全策略已拦截敏感文件：${path.basename(target)}`, 403);
      }
      pushFile(target, allowDirs ? rel : path.basename(target), stat);
    } else if (stat.isDirectory()) {
      if (!allowDirs) {
        throw new ZipValidationError(`不支持直接打包目录：${item}`, 400);
      }
      walkDir(target, rel, 1);
    }
  }

  if (entries.length === 0) {
    throw new ZipValidationError('所选项目中没有可打包的文件（敏感文件/隐藏文件/依赖目录已自动跳过）', 400);
  }

  return { entries, totalBytes };
}

export function createTicketStore() {
  const map = new Map();

  const prune = () => {
    const now = Date.now();
    for (const [k, v] of map.entries()) {
      if (now > v.expiresAt) map.delete(k);
    }
    while (map.size > MAX_PENDING_TICKETS) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  };

  return {
    create(payload) {
      prune();
      const ticket = crypto.randomBytes(16).toString('hex');
      map.set(ticket, { ...payload, expiresAt: Date.now() + TICKET_TTL_MS });
      return ticket;
    },
    consume(ticket) {
      prune();
      const rec = map.get(ticket);
      if (!rec) return null;
      map.delete(ticket); // 一次性令牌：立即作废
      if (Date.now() > rec.expiresAt) return null;
      return rec;
    },
  };
}

let activeZipStreams = 0;

function writeChunk(res, buf) {
  if (res.destroyed || res.writableEnded) return Promise.resolve(false);
  if (res.write(buf)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onDrain = () => { cleanup(); resolve(true); };
    const onClose = () => { cleanup(); resolve(false); };
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
  });
}

function buildArchiveDisposition(filename) {
  const clean = String(filename || 'archive.zip').replace(/[\r\n"\\]/g, '_');
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_') || 'archive.zip';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

export function defaultZipName(scope = 'files') {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const safeScope = String(scope || 'files').replace(/[^a-z0-9_-]/gi, '') || 'files';
  return `${safeScope}-${stamp}.zip`;
}

export async function streamZipResponse(req, res, { entries, archiveFilename = 'archive.zip' }) {
  if (activeZipStreams >= MAX_CONCURRENT_ZIPS) {
    res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: '当前正在打包下载的任务较多，请稍候几秒再试' }));
    return;
  }

  activeZipStreams += 1;
  let aborted = false;
  let currentSource = null;
  let currentDeflate = null;

  const onClose = () => {
    if (!res.writableEnded) {
      aborted = true;
      currentSource?.destroy();
      currentDeflate?.destroy();
    }
  };
  res.once('close', onClose);
  req.once('aborted', onClose);

  try {
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': buildArchiveDisposition(archiveFilename),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });

    const centralRecords = [];
    let offset = 0;
    // Bit 3 (0x0008): 使用 Data Descriptor 流式写出 CRC/大小；Bit 11 (0x0800): UTF-8 文件名
    const gpFlag = 0x0808;

    for (const entry of entries) {
      if (aborted) break;
      const nameBuf = Buffer.from(entry.archivePath, 'utf8');
      const method = entry.store ? 0 : 8;
      const { dosTime, dosDate } = dosDateTime(entry.mtimeMs);
      const localOffset = offset;

      // Local File Header (30 bytes + name)
      const lfh = Buffer.allocUnsafe(30);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(20, 4); // version needed: 2.0
      lfh.writeUInt16LE(gpFlag, 6);
      lfh.writeUInt16LE(method, 8);
      lfh.writeUInt16LE(dosTime, 10);
      lfh.writeUInt16LE(dosDate, 12);
      lfh.writeUInt32LE(0, 14); // crc32 (in data descriptor)
      lfh.writeUInt32LE(0, 18); // compressed size
      lfh.writeUInt32LE(0, 22); // uncompressed size
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(0, 28); // extra len

      if (!(await writeChunk(res, lfh)) || !(await writeChunk(res, nameBuf))) {
        aborted = true;
        break;
      }
      offset += lfh.length + nameBuf.length;

      let crc = 0;
      let uncompressedSize = 0;
      let compressedSize = 0;

      const fileStream = fs.createReadStream(entry.absPath);
      currentSource = fileStream;

      if (entry.store) {
        for await (const chunk of fileStream) {
          if (aborted) break;
          crc = zlib.crc32(chunk, crc);
          uncompressedSize += chunk.length;
          compressedSize += chunk.length;
          if (!(await writeChunk(res, chunk))) {
            aborted = true;
            fileStream.destroy();
            break;
          }
        }
      } else {
        const deflater = zlib.createDeflateRaw({ level: 6 });
        currentDeflate = deflater;
        fileStream.on('data', (chunk) => {
          crc = zlib.crc32(chunk, crc);
          uncompressedSize += chunk.length;
        });
        fileStream.on('error', (err) => deflater.destroy(err));
        fileStream.pipe(deflater);
        for await (const compChunk of deflater) {
          if (aborted) {
            fileStream.destroy();
            deflater.destroy();
            break;
          }
          compressedSize += compChunk.length;
          if (!(await writeChunk(res, compChunk))) {
            aborted = true;
            fileStream.destroy();
            deflater.destroy();
            break;
          }
        }
        currentDeflate = null;
      }
      currentSource = null;
      if (aborted) break;

      offset += compressedSize;

      // Data Descriptor (16 bytes with PK\x07\x08 signature)
      const dd = Buffer.allocUnsafe(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(crc >>> 0, 4);
      dd.writeUInt32LE(compressedSize >>> 0, 8);
      dd.writeUInt32LE(uncompressedSize >>> 0, 12);
      if (!(await writeChunk(res, dd))) {
        aborted = true;
        break;
      }
      offset += dd.length;

      centralRecords.push({
        nameBuf,
        method,
        dosTime,
        dosDate,
        crc: crc >>> 0,
        compressedSize: compressedSize >>> 0,
        uncompressedSize: uncompressedSize >>> 0,
        localOffset: localOffset >>> 0,
      });
    }

    if (!aborted) {
      const cdStart = offset;
      let cdSize = 0;
      for (const rec of centralRecords) {
        const cdh = Buffer.allocUnsafe(46);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE(20, 4); // version made by
        cdh.writeUInt16LE(20, 6); // version needed
        cdh.writeUInt16LE(gpFlag, 8);
        cdh.writeUInt16LE(rec.method, 10);
        cdh.writeUInt16LE(rec.dosTime, 12);
        cdh.writeUInt16LE(rec.dosDate, 14);
        cdh.writeUInt32LE(rec.crc, 16);
        cdh.writeUInt32LE(rec.compressedSize, 20);
        cdh.writeUInt32LE(rec.uncompressedSize, 24);
        cdh.writeUInt16LE(rec.nameBuf.length, 28);
        cdh.writeUInt16LE(0, 30); // extra len
        cdh.writeUInt16LE(0, 32); // comment len
        cdh.writeUInt16LE(0, 34); // disk start
        cdh.writeUInt16LE(0, 36); // internal attrs
        cdh.writeUInt32LE(0, 38); // external attrs
        cdh.writeUInt32LE(rec.localOffset, 42);
        await writeChunk(res, cdh);
        await writeChunk(res, rec.nameBuf);
        cdSize += cdh.length + rec.nameBuf.length;
      }

      const eocd = Buffer.allocUnsafe(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(centralRecords.length, 8);
      eocd.writeUInt16LE(centralRecords.length, 10);
      eocd.writeUInt32LE(cdSize >>> 0, 12);
      eocd.writeUInt32LE(cdStart >>> 0, 16);
      eocd.writeUInt16LE(0, 20);
      await writeChunk(res, eocd);
      if (!res.writableEnded) res.end();
    }
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: `打包失败：${err?.message || String(err)}` }));
    } else if (!res.destroyed) {
      res.destroy();
    }
  } finally {
    res.off('close', onClose);
    req.off('aborted', onClose);
    activeZipStreams = Math.max(0, activeZipStreams - 1);
  }
}
