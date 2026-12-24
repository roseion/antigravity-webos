#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="webos.service"
SERVICE_TEMPLATE="${PROJECT_DIR}/deploy/webos.service.template"
USER_SYSTEMD_DIR="${HOME}/.config/systemd/user"
TARGET_UNIT="${USER_SYSTEMD_DIR}/${SERVICE_NAME}"
NODE_BIN="$(command -v node || echo /usr/bin/node)"

cmd="${1:-status}"

case "${cmd}" in
  install-service)
    mkdir -p "${USER_SYSTEMD_DIR}"
    sed \
      -e "s|{{PROJECT_DIR}}|${PROJECT_DIR}|g" \
      -e "s|{{HOME}}|${HOME}|g" \
      -e "s|{{NODE_BIN}}|${NODE_BIN}|g" \
      "${SERVICE_TEMPLATE}" > "${TARGET_UNIT}"
    systemctl --user daemon-reload
    systemctl --user enable --now "${SERVICE_NAME}"
    echo "WebOS 后台服务已安装并启动。"
    systemctl --user status "${SERVICE_NAME}" --no-pager -n 10 || true
    ;;
  start)
    systemctl --user start "${SERVICE_NAME}"
    echo "WebOS 服务已启动。"
    ;;
  stop)
    systemctl --user stop "${SERVICE_NAME}"
    echo "WebOS 服务已停止。"
    ;;
  restart)
    systemctl --user restart "${SERVICE_NAME}"
    echo "WebOS 服务已重启。"
    ;;
  status)
    systemctl --user status "${SERVICE_NAME}" --no-pager -n 15
    ;;
  logs)
    journalctl --user -u "${SERVICE_NAME}" -n 50 -f
    ;;
  passwd)
    "${NODE_BIN}" "${PROJECT_DIR}/server/cli-passwd.mjs" "${@:2}"
    ;;
  *)
    echo "用法: ./webos.sh {install-service|start|stop|restart|status|logs|passwd}"
    exit 1
    ;;
esac
