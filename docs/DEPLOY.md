# 部署与上线指南

> 状态：**加固与持久化已完成**（限流、握手超时、帧上限、审计日志、备份恢复）。本文覆盖从零到可访问的可复现步骤、环境变量表、反向代理与 TLS、安全策略。
> 局域网/虚拟局域网快速运行见 `RUN-LAN.md`；推送到自有设备见 `scripts/deploy-device.ps1`（本文第 8 节）；本文面向“公网/长期运行”场景。

## 0. 一句话

**一个 Node 进程 = 整桌游戏。** 单机承载静态前端、WebSocket、房间真值、仲裁与模型请求；浏览器只连 `ws://主机/ws`，不持密钥、不参与判定。公网部署只需把这个进程放到一台有公网入口的机器上，可选加反向代理提供 TLS。

## 1. 从零到可访问（可复现步骤）

### 1.1 前置

- Node.js **20+**（项目零 npm 依赖，无需 `npm install`，无需构建）。
- 一台可被访问的主机（云服务器、家用电脑 + 端口映射 / 内网穿透、或虚拟局域网）。

### 1.2 启动

```powershell
# 主机（Windows PowerShell）
cd prism-tavern
$env:HOST = "0.0.0.0"                              # 监听所有网卡
$env:PORT = "8787"
$env:LLM_BASE_URL = "https://tokenrhythm.studio/v1"
$env:LLM_API_KEY = "你的key"                        # 只放环境变量，不落盘、不进仓库
$env:LLM_MODEL = "neohorse-1.5-flash-preview"
node server/index.js
```

或使用 `.env`（已 gitignore）：把 `.env.example` 复制为 `.env` 后填写。服务端启动时会自行读取项目根的 `.env`（`server/config.js`），已存在的环境变量优先，因此不需要 `--env-file`。

启动成功输出：

```
棱镜酒馆 Prism Tavern 已启动: http://127.0.0.1:8787
房间: r_tavern（开放）
模型: neohorse-1.5-flash-preview -> 已启用
持久化: D:\...\prism-tavern\data（快照间隔 30000ms）
日志: D:\...\prism-tavern\logs\prism.log（级别 info，轮转 5）
```

### 1.3 访问

浏览器打开 `http://主机IP:8787`，进入房间，导入角色卡（PNG/JSON/CHARX），开始游玩。

### 1.4 验证清单

| 检查 | 期望 |
|---|---|
| `/api/health` | `{ "ok": true, ... }` |
| `/api/config` | `llmAvailable: true`（配了 Key） |
| `/api/ai-calls` 无 token | `403`（观测台默认关闭） |
| 导入一张角色卡 | 入场页预览正常 |
| 提交一句台词 | 公共叙事出现，模型叙事返回（响应时长取决于所选模型，超时上限见 `LLM_TIMEOUT_MS`） |
| 关闭进程再启动 | 房间成员与 seq 自动恢复 |

## 2. 环境变量表

| 变量 | 默认 | 说明 |
|---|---|---|
| `HOST` | `127.0.0.1` | 监听地址。局域网/公网必须 `0.0.0.0` |
| `PORT` | `8787` | 监听端口 |
| `ROOM_ID` | `r_tavern` | 默认房间 ID |
| `ROOM_TOKEN` | 空 | 房间口令。设置后进入需输入，客户端与主机不一致会被拒 |
| `LLM_BASE_URL` | 空 | 模型网关 base URL。空则仲裁走规则降级 |
| `LLM_API_KEY` | 空 | **只放环境变量**，浏览器永不接触 |
| `LLM_MODEL` | 空 | 模型名，如 `bailu-auto` |
| `LLM_TIMEOUT_MS` | `30000` | 单次模型调用超时 |
| `BEAT_WINDOW_MS` | `1200` | beat 合并窗口（窗口内动作合并仲裁） |
| `CONTEXT_BUDGET` | `3000` | 模型上下文 token 预算（角色设定/真值/世界书/历史裁剪） |
| `HEARTBEAT_MS` | `30000` | WS 心跳间隔（判定连接存活，一致性由 seq 保证） |
| `RATE_LIMIT_CAPACITY` | `30` | 每连接限流令牌桶容量 |
| `RATE_LIMIT_REFILL` | `10` | 每连接每秒补牌数 |
| `CARD_PARSE_LIMIT_BYTES` | `4MB` | 角色卡上传/解析体积上限 |
| `DATA_DIR` | `<项目>/data` | 持久化数据目录（审计 JSONL + 快照） |
| `SNAPSHOT_INTERVAL_MS` | `30000` | 快照定时落盘间隔 |
| `MAX_LOG_BYTES` | `5MB` | 单房间审计 JSONL 轮转阈值 |
| `LOG_ROTATION` | `3` | 保留最近轮转文件数 |
| `OBSERVATORY_TOKEN` | 空 | GM 观测台令牌。**未设置时 `/api/ai-calls` 与 `/admin` 默认关闭** |
| `LOG_LEVEL` | `info` | 日志级别（文件 `logs/prism.log`） |

## 3. 反向代理与 TLS

浏览器与主机之间是明文 WS（`ws://`）。公网建议用 TLS 终结在反向代理，WS 升级为 `wss://`。本项目对 WS 升级不做任何额外握手校验，代理只需转发 `/` 与 `/ws`。

### 3.1 Caddy（推荐，自动 HTTPS）

```
# Caddyfile
prism.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

启动 `caddy run`，Caddy 自动申请/续期证书。客户端访问 `https://prism.example.com`，WS 自动走 `wss://`。

### 3.2 Nginx（手动证书）

```nginx
server {
    listen 443 ssl;
    server_name prism.example.com;

    ssl_certificate     /etc/letsencrypt/live/prism.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/prism.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
    }
}
```

TLS 证书用 `certbot` 签发，或直接用云厂商的负载均衡/网关的证书。

## 4. 安全策略

- **密钥边界**：`LLM_API_KEY` 只存在于主机进程环境变量。**任何情况下不要**把它写进 `public/`、仓库、或下发到浏览器。前端 `/api/config` 只暴露 `llmAvailable` 布尔，不返回密钥。
- **绑定地址**：开发默认 `127.0.0.1`；对外必须显式 `HOST=0.0.0.0`。不要在没有口令的情况下把开放端口暴露到公网。
- **房间口令**：设置 `ROOM_TOKEN` 后，进房间需匹配口令；不匹配的连接被断开（`bad_room_token`）。口令是共享的“房间门禁”，非身份认证——它控制“谁能进”，不区分“谁是谁”。
- **房主权限**：`state.patch`（改 `/rules/*`）只允许房主（第一个进房间者）；普通玩家发此类消息收到 `host_only` 拒绝。模型不能改 `/rules/*`，只能写 `/entities/*`（`validateVerdict` 白名单）。
- **限流**：每连接令牌桶（`RATE_LIMIT_*`），超频返回 `rate_limited`，连续超限断开。
- **角色卡解析**：`/api/cards/parse` 有体积上限；解析后只保留标准化字段，丢弃原始二进制。

## 5. 备份与迁移

- **数据目录**：`DATA_DIR`（默认 `<项目>/data/`）。每房间一个子目录，含 `events.jsonl`（审计）与 `snapshot.json`（真值快照）。
- **备份**：停止服务后整体复制 `data/` 即可（或在线复制 `snapshot.json`，审计允许部分缺失）。
- **恢复**：把 `data/` 放回新主机，设置相同 `ROOM_TOKEN`（若房间需口令），启动即自动恢复。
- **迁移注意**：恢复以快照为准；审计 JSONL 仅作审计与轮转，不参与恢复。角色卡、成员、真值、seq 均随快照恢复。

## 6. 故障排查

| 症状 | 原因 | 处理 |
|---|---|---|
| 公网连不上 | 防火墙/安全组未放行端口 | 放行 8787（或代理端口），确认 `HOST=0.0.0.0` |
| 页面能开但 WS 连不上 | 代理未转发 `/ws` | 检查 `Upgrade`/`Connection` 头 |
| 模型不响应，仲裁走规则降级 | 未配 `LLM_*` 或超时 | 看启动日志“未配置”；调大 `LLM_TIMEOUT_MS` |
| 重启后房间“消失” | `DATA_DIR` 换了 / 权限 | 固定 `DATA_DIR`，确认进程有写权限 |
| 客户端被断 | 口令不符 | 统一 `ROOM_TOKEN` |
| 频繁 `rate_limited` | 消息过快 | 调大 `RATE_LIMIT_CAPACITY`/`REFILL` |
| 部署后旧代码仍在跑 | `git archive --prefix=prism-tavern/` 包内带顶层目录，在项目目录内直接解压会嵌套成 `prism-tavern/prism-tavern/...`，未覆盖运行文件 | 解压时加 `--strip-components=1` 去掉顶层前缀，再 `restart.sh` |

## 7. 部署到自有设备（`scripts/deploy-device.ps1`）

自有 Linux 设备（例如一台常开的旧机器）上跑服务，用这个脚本一键推送与重启。目标地址来自 `PRISM_DEVICE` 环境变量，默认 `kali@127.0.0.1`，因此**仓库里不含任何内网地址**：

```powershell
$env:PRISM_DEVICE = 'user@192.168.x.x'   # 换成你的设备地址
powershell -ExecutionPolicy Bypass -File scripts\deploy-device.ps1        # 执行前确认
powershell -ExecutionPolicy Bypass -File scripts\deploy-device.ps1 -Force # 跳过确认
```

前置条件：

- 本机已配置到该设备的 ssh 免密登录（脚本用 `BatchMode=yes`）。
- `data/world-templates.json` 存在（世界模板，脚本单独推送）。
- 仓库上一级目录有 `world-assets/`（约 140MB 立绘/图鉴素材，不入库，脚本单独打包推送）。

脚本做六步：打包 → scp → MD5 校验 → 设备端解压 → 重启服务 → 健康检查（`/api/health` 与一张 `/art/...` 立绘）。

固化的坑（不要删）：

- `git archive HEAD` **不带** `--prefix`，避免解出 `prism-tavern/prism-tavern/...` 嵌套目录、旧路由残留。
- 世界素材必须解到 `$HOME`：服务端按 `../../world-assets` 解析 `/art/*`，解错位置立绘全部 404。
- 启动用 `HOST=0.0.0.0` + `setsid nohup`，端口 8787；`config.js` 默认监听 `127.0.0.1`，不显式覆盖设备永远连不上。
- 解压前先比对 MD5，不一致直接中止。
- 远端命令里避免出现内嵌双引号（PowerShell 5.1 传给 ssh.exe 会转义错误），脚本已按此约束写成。

注意：`git archive HEAD` 依赖该目录已是 git 仓库并有提交；首次使用先 `git init` 并做一次提交。

## 8. 明确不做（当前阶段）

- 多进程/多机负载均衡：单进程单事件循环已够一桌（<12 人）；模型调用是主机网络等待，不阻塞浏览器渲染。
- 账号体系与鉴权：只有房间口令门禁，无用户登录。
- 独立管理后台：见 `DOMAIN-MODEL` 的“角色卡/管理界面分工”；房主改规则走 `state.patch`。
