# Antigravity WebOS

> 专为 **Google Antigravity CLI (`agy`)** 打造的轻量级全中文网页控制台——把命令行 AI Agent 变成开箱即用、带密码保护的浏览器工作台。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933.svg)](https://nodejs.org/)

---

## 为什么做这个项目？

在云电脑或无图形界面的 Linux 服务器上使用 `agy` 命令行版时，日常切换项目、找回历史对话、查看额度、传图/下载文件、切换模型和思考深度都需要记大量命令。

**Antigravity WebOS** 通过 `agy acp`（Agent Client Protocol）与 `agy` 原生对接，提供一个极轻量（仅依赖单个 `ws` 包、零前端构建工具、内存占用极低）、全中文、手机/桌面自适应的网页管理台，让你彻底告别背命令。

---

## 核心功能

- **安全访问控制**
  - 独立登录密码（`scrypt` 随机加盐哈希，权限 `600` 持久化在 `data/auth.json`），支持网页内在线修改密码。
  - HMAC-SHA256 签名 `HttpOnly` Cookie 会话 + 连续 5 次登录失败锁定 5 分钟防暴力破解。
  - 所有 HTTP 接口与 WebSocket 升级均强制鉴权；所有文件操作均带严格的路径防穿越与符号链接越界校验。
- **桌面版体验：「项目 → 旗下对话」分级管理**
  - 左侧栏按项目文件夹折叠/展开管理多对话，支持直接从网页新建项目文件夹、安全删除空/非空项目（非空需手动输入名称二次确认，自动保护 WebOS 自身源码目录）。
  - 支持项目与对话搜索、自定义中文备注名、置顶收藏、删除旧对话、一键导出完整聊天记录为 Markdown（直接下载或保存至 `exports`）。
- **完整流式交互与权限控制**
  - 实时流式 Markdown 渲染（防 XSS + 代码块一键复制）、折叠展示思考过程与工具执行输入/输出、一键停止任务。
  - 当 AI 准备改文件或执行命令时，底部弹出防撑爆的可滚动 **「允许 / 拒绝 / 取消」** 确认卡片，也支持按对话单独开启「全自动允许」。
  - 顶部一键切换模型、思考深度（低/中/高/极高）和运行模式（默认需确认 / 自动允许编辑 / 规划模式）。
- **悬浮监控小窗（可拖动 / 靠左 / 靠右 / 最小化）**
  - **账号额度**：Gemini / Claude 双紫色进度条、重置倒计时、周进度参考刻度线、节奏状态与预计可撑天数测算。
  - **会话统计**：轮次/步数、实际模型、累计 Token、API 参考费用、平均/峰值/最近速度（`tok/s`）、纯原生 SVG 速度与缓存双曲线折线图、缓存命中率与耗时拆解。
- **Orchestrator 模型配置与 Google AI Studio API 密钥一键切换**
  - **Orchestrator 设置**：精简基础模型下拉框 + **思考档位滑动条**（低档 / 中档 / 高档 / 更高档），支持设为新建对话默认模式。
  - **Google AI Studio API 密钥（BYOK）**：密钥受保护保存在 `~/.config/agent-secrets.env`（`600` 权限，接口永不回显明文），支持在 **Google 账号套餐** 与 **API 密钥按量计费** 之间一键无缝切换，悬浮小窗实时醒目提示。
- **文件上传、成品下载与只读浏览**
  - **上传目录 (`uploads`)**：开箱即用内置流式上传（也支持通过 `WEBOS_UPLOAD_PROXY_URL` 复用已有上传服务）；聊天框支持 **「📎 上传」**、**`Ctrl+V` 粘贴截图**与**输入框上方附件缩略图预览**（可点击放大或 `×` 移除），已发送的图片在聊天气泡中同样直接渲染为可点击放大的缩略图。
  - **成品下载 (`exports`)**：安全下载、在线预览与清理。
  - **只读浏览 (`workspace` / 可选 `gdrive`)**：单层按需懒加载、面包屑导航、自动过滤 `node_modules`/`.git`/`.venv` 及敏感配置目录，支持图片/文本安全预览与一键插入对话。
  - **多文件批量打包下载（ZIP）**：在上传、成品、项目与云盘列表中支持勾选多个文件/文件夹，服务端零依赖流式打包下载 ZIP（带一次性令牌与敏感文件自动过滤）。
- **手机远程控制（Remote Control）**
  - 在「系统设置 → 手机远程控制」中一键开启/停止官方 `agy remote-control` 守护服务、修改设备显示名并查看在线状态，让手机版 Antigravity Mobile APP 直接连接本云电脑。
- **多套风格皮肤与移动端体验优化**
  - 支持 **浅色 / 深色 / 跟随系统** 三种明暗模式，内置 **8 套双模式风格皮肤**（经典清爽、极光毛玻璃、暖纸书卷、森系薄荷、落日微醺、极客霓虹、微信气泡、Windows 98），支持顶部栏 `🎨 外观` 快捷弹窗与系统设置双入口实时切换，刷新不闪白。
  - 手机小屏支持顶部工具栏一键压缩为单行（`▲ 收起` / `▼ 展开`）、默认单行紧凑输入框与 `100dvh` 自适应视口，大幅提升移动端对话阅读空间。
  - **PWA 桌面独立应用模式**：内置应用清单（`manifest.json`）、多尺寸图标（含安卓自适应 Maskable 图标与 iOS 图标）与网络优先 Service Worker，支持在手机版 Edge / Chrome / Safari 中安装到主屏幕作为无地址栏独立应用运行，自动适配子路径部署、Basic Auth 凭据透传、动态状态栏 `theme-color` 与安全区留白。

---

## 环境要求

- Linux 服务器 / 云电脑（推荐 Ubuntu 22.04 / 24.04）
- **Node.js 20+**（推荐 Node.js 22 LTS）
- 已安装并登录 **Antigravity CLI (`agy`)**

---

## 快速安装部署（新云电脑一键上手）

```bash
# 1. 克隆仓库
git clone https://github.com/roseion/antigravity-webos.git
cd antigravity-webos

# 2. 运行一键部署脚本（安装依赖、生成 .env、注册并启动 systemd 后台服务）
chmod +x install.sh webos.sh
./install.sh

# 3. 设置网页登录密码（必做，输入时不会回显）
./webos.sh passwd

# 4. （推荐）开启用户常驻，确保退出 SSH 后后台服务不会停止
sudo loginctl enable-linger "$USER"
```

默认监听在 `127.0.0.1:8800`，**强烈建议配合 Caddy 或 Nginx 反代到 HTTPS 访问**。

---

## 反向代理配置示例

所有静态资源、API 与 WebSocket 均采用动态相对路径，同时兼容根路径 `/` 与任意子路径（如 `/webos/`）。

### Caddy 示例（推荐，自动申请 HTTPS 证书）

```caddyfile
your-domain.com {
	encode zstd gzip

	redir /webos /webos/ permanent

	handle_path /webos/* {
		reverse_proxy 127.0.0.1:8800
	}
}
```

### Nginx 示例

```nginx
location = /webos {
    return 301 /webos/;
}

location /webos/ {
    proxy_pass http://127.0.0.1:8800/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
}
```

---

## 环境变量配置（`.env`）

复制 `.env.example` 为 `.env` 即可按需自定义（所有项均可选）：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `WEBOS_HOST` | `127.0.0.1` | 服务监听地址 |
| `WEBOS_PORT` | `8800` | 服务监听端口 |
| `WEBOS_WORKSPACE_DIR` | `~/workspace` | 主工作区（新建/管理项目目录） |
| `WEBOS_UPLOADS_DIR` | `~/uploads` | 上传文件保存目录 |
| `WEBOS_EXPORTS_DIR` | `~/exports` | 成品下载目录 |
| `WEBOS_GDRIVE_DIR` | *(留空禁用)* | 可选云盘挂载目录（例如 rclone 挂载目录，留空则隐藏云盘标签） |
| `WEBOS_UPLOAD_PROXY_URL` | *(留空使用内置)* | 可选外部上传服务地址（例如 `http://127.0.0.1:7682`）；留空时使用内置上传 |
| `WEBOS_EXPORTS_PUBLIC_URL` | *(留空隐藏)* | 可选外部文件列表快捷链接（如 `https://your-domain.com/files/`） |
| `WEBOS_MONITOR_SERVICES` | *(自动探测)* | 在系统状态中监测的 systemd 系统服务（逗号分隔，如 `caddy,ttyd`） |

---

## 日常管理命令

```bash
./webos.sh passwd           # 设置或修改登录密码
./webos.sh status           # 查看运行状态
./webos.sh restart          # 重启后台服务
./webos.sh stop             # 停止服务
./webos.sh start            # 启动服务
./webos.sh logs             # 实时查看日志
./webos.sh install-service  # 重新生成并安装 systemd 用户级服务
```

---

## 安全提示

- 切勿在未配置 HTTPS 的公网明文端口直接暴露本服务。
- `data/`、`.env` 与 `~/.config/agent-secrets.env` 均包含敏感信息，请勿提交到任何 Git 仓库。
- 网页端「全自动允许」开关会跳过操作确认弹窗，日常建议保持关闭（使用“默认需确认”模式）。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
