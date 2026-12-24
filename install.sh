#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${PROJECT_DIR}"

echo "=== Antigravity WebOS 一键部署脚本 ==="

# 1. Check Node.js >= 20
if ! command -v node >/dev/null 2>&1; then
  echo "错误：未检测到 Node.js，请先安装 Node.js 20 或以上版本。"
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "${NODE_MAJOR}" -lt 20 ]; then
  echo "错误：当前 Node.js 版本过低（v${NODE_MAJOR}），需要 Node.js 20+。"
  exit 1
fi
echo "✓ Node.js $(node -v)"

# 2. Check agy CLI
if ! command -v agy >/dev/null 2>&1; then
  echo "提示：未在当前 PATH 中检测到 agy 命令，请确认已安装 Antigravity CLI 并完成登录（agy login）。"
else
  echo "✓ 已检测到 agy：$(command -v agy)"
fi

# 3. Install minimal runtime dependency (ws)
echo "正在安装依赖..."
npm install --omit=dev

# 4. Prepare .env if not present
if [ ! -f "${PROJECT_DIR}/.env" ]; then
  cp "${PROJECT_DIR}/.env.example" "${PROJECT_DIR}/.env"
  chmod 600 "${PROJECT_DIR}/.env"
  echo "✓ 已根据 .env.example 生成 .env（可按需编辑端口与目录）"
fi

# 5. Ensure default workspace/uploads/exports directories exist
mkdir -p "${HOME}/workspace" "${HOME}/uploads" "${HOME}/exports"

# 6. Install systemd user service if systemd is available
chmod +x "${PROJECT_DIR}/webos.sh"
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  "${PROJECT_DIR}/webos.sh" install-service
  echo ""
  echo "提示：若希望退出所有 SSH/终端后服务依然常驻，请执行："
  echo "  sudo loginctl enable-linger ${USER}"
else
  echo "提示：当前环境未启用 systemd --user，可直接运行以下命令启动："
  echo "  npm start"
fi

echo ""
echo "=== 部署完成！下一步 ==="
echo "1. 设置网页登录密码（必做）："
echo "   ${PROJECT_DIR}/webos.sh passwd"
echo "2. 默认本机访问地址：http://127.0.0.1:8800/"
echo "   建议配合 Caddy 或 Nginx 反代至 HTTPS（参考 README.md）。"
