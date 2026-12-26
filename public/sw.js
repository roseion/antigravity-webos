const CACHE_NAME = 'webos-shell-v1.12.0';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('webos-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

function isStaticAsset(relPath) {
  return /\.(?:css|js|svg|png|ico|webmanifest)$/i.test(relPath) || relPath === 'manifest.json';
}

function createOfflineResponse() {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>WebOS · 网络未连接</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      background: #f5f7fa; color: #1f2937; padding: 20px; box-sizing: border-box; }
    .card { max-width: 360px; width: 100%; background: #fff; border: 1px solid #dfe4ec;
      border-radius: 14px; padding: 24px; text-align: center; box-shadow: 0 4px 16px rgba(15,23,42,.08); }
    h1 { margin: 0 0 8px; font-size: 18px; }
    p { margin: 0 0 18px; font-size: 14px; color: #64748b; line-height: 1.6; }
    button { border: none; border-radius: 8px; background: #2563eb; color: #fff;
      padding: 10px 20px; font-size: 14px; font-weight: 500; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>暂时无法连接到 WebOS</h1>
    <p>当前网络不可用或云电脑服务正在重启，请检查网络后重试。</p>
    <button onclick="location.reload()">重新连接</button>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const scopePath = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scopePath)) return;

  const relPath = url.pathname.slice(scopePath.length);
  // Never intercept API calls, uploads/downloads, or WebSocket endpoints
  if (relPath.startsWith('api/') || relPath === 'ws' || relPath.startsWith('ws/')) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((cached) => cached || createOfflineResponse()))
    );
    return;
  }

  if (isStaticAsset(relPath)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
