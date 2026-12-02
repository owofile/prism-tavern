<div align="center">

# 棱镜酒馆 Prism Tavern

**多人分视角 AI 跑团 Web 应用 —— 同一张桌子，不同的视线。**

所有玩家看的是同一场事件，但各自收到的叙事、能看的状态、能去的地方可以完全不同。

[![版本][badge-version]][tag] [![Node][badge-node]][nodejs] [![零依赖][badge-deps]](#技术栈) [![状态 alpha][badge-alpha]](#当前状态) [![OpenAI 兼容][badge-llm]][llm-roles] [![License MIT][badge-license]](LICENSE)

</div>

---

## 当前状态

> **alpha 测试版**。完整流程可玩（准备大厅 → 开局 → 行动/移动 → 裁决 → 叙事 → 世界涌现），已有多设备真机与真模型跑通记录。接口、配置目录与协议字段都还可能变动，欢迎提交 [issue](https://github.com/owofile/prism-tavern/issues)。已知边界与路线见 [`docs/ROADMAP.md`](docs/ROADMAP.md)。

## 功能一览

| 能力 | 说明 | 深入 |
|---|---|---|
| **分视角** | 区域可见性、私密频道、GM 观测台；服务端是唯一真值 | [PROTOCOL](docs/PROTOCOL.md) · [DOMAIN-MODEL](docs/DOMAIN-MODEL.md) |
| **叙事 AI 单源驱动** | 一个叙事模型产出全部信息（剧情 + 状态 + 位置），前端用正则截取标记更新界面 | [GAMEPLAY](docs/GAMEPLAY.md) |
| **移动是说话，不是点图** | 一句意图表达去哪，服务端只在相邻区域解析目的地；地图纯展示 | [GAMEPLAY](docs/GAMEPLAY.md) |
| **准备大厅** | 定世界观、按世界观生成属性维度、全员捏卡后开局 | [LOBBY](docs/LOBBY.md) |
| **世界会长** | 模型可声明新区域 / NPC / 关系，服务端强校验后落地，地图即时刷新 | [EMERGENCE](docs/EMERGENCE.md) |
| **AI 队友** | 单人玩时可加有性格的 AI 角色，每次玩家行动后自动跟一次 | [AI-MATE](docs/AI-MATE.md) |
| **不配模型也能玩** | 仲裁自动走规则降级，界面显示「规则裁决」徽标 | [ARCHITECTURE](docs/ARCHITECTURE.md) |

## 技术栈

- **运行时**：Node.js **20+**，零依赖 —— 没有 `npm install`，没有构建步骤，没有打包器。
- **服务端**：单进程；手写最小 RFC 6455 WebSocket；JSONL 追加事件日志 + 快照恢复；结构化日志（按大小轮转）；OpenAI 兼容 LLM 客户端（可选，不绑定任何服务商/模型）。
- **前端**：原生 JS + CSS，浏览器只与自家服务端通信；`<canvas>` 画地图。
- **模型**：任何 OpenAI 兼容的 `chat/completions` 接口都能接，用哪家、免费还是付费由你自己决定。

## 快速开始

```powershell
node server/index.js
```

打开 <http://127.0.0.1:8787>，输入昵称进入。再开一个标签页（或另一台设备）用同一房间号加入，就能看到两个玩家各自的视角。

多设备联机（放行 TCP 8787，配法见 [RUN-LAN](docs/RUN-LAN.md)）：

```powershell
$env:HOST="0.0.0.0"; node server/index.js
```

配置写在 `.env`（项目根，已 gitignore）或环境变量里，两者都缺省时用内置默认。

## 配置模型（可选）

不配置也能跑（走规则降级）。要 AI 叙事：入场页或顶栏 →「API 设置」→ 填 baseURL / model / key → 测试连接 → 保存，改完即时生效。也可用环境变量：复制 `.env.example` 为 `.env`。配置落 `data/llm-config.json`，已 gitignore。完整角色分工、报错与超时排查见 [`docs/LLM-ROLES.md`](docs/LLM-ROLES.md)。

## 安全一句话

**密钥不入库**：`.env` / `data/` / `logs/` 已被 gitignore；代码与内置预设里的 `apiKey` 一律留空，由使用者自己填；浏览器永不接触密钥；GM 观测台未配 `OBSERVATORY_TOKEN` 时默认关闭。详细约定见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

## 文档导航

玩法机制细节都在 `docs/` 下，README 只作索引：

| 想了解 | 看 |
|---|---|
| 玩法机制（叙事单源 / 标记语法 / 移动 / 涌现） | [`docs/GAMEPLAY.md`](docs/GAMEPLAY.md) |
| 架构总览 / 分层 / 不变量 | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| 通信协议（消息 / seq / 事件 / 错误码） | [`docs/PROTOCOL.md`](docs/PROTOCOL.md) |
| 领域模型 / 真值结构 / 补丁白名单 | [`docs/DOMAIN-MODEL.md`](docs/DOMAIN-MODEL.md) |
| 模块地图（每个文件负责什么） | [`docs/MODULES.md`](docs/MODULES.md) |
| 准备大厅 / 角色创建 / 属性模板 | [`docs/LOBBY.md`](docs/LOBBY.md) |
| 预设世界观卡 | [`docs/WORLDVIEW-PRESETS.md`](docs/WORLDVIEW-PRESETS.md) |
| 世界涌现（运行时新区域/NPC/关系） | [`docs/EMERGENCE.md`](docs/EMERGENCE.md) |
| 世界观丰富化与记忆 | [`docs/WORLD-RICHNESS.md`](docs/WORLD-RICHNESS.md) |
| LLM 多角色分工与故障排查 | [`docs/LLM-ROLES.md`](docs/LLM-ROLES.md) |
| LLM 配置管理页面 | [`docs/LLM-CONFIG.md`](docs/LLM-CONFIG.md) |
| 叙事预设（提示词注入） | [`docs/NARRATOR-PRESETS.md`](docs/NARRATOR-PRESETS.md) |
| GM 观测台 / AI 遥测 | [`docs/GM-OBSERVATORY.md`](docs/GM-OBSERVATORY.md) |
| AI 队友 / 人格系统 | [`docs/AI-MATE.md`](docs/AI-MATE.md) |
| 信息面板 / 关系网 / 故事摘要 | [`docs/INFO-PANEL.md`](docs/INFO-PANEL.md) |
| 房间管理 / 续玩 | [`docs/ROOM-MANAGEMENT.md`](docs/ROOM-MANAGEMENT.md) |
| 移动端 / 主题 | [`docs/UI-MOBILE-THEME.md`](docs/UI-MOBILE-THEME.md) |
| 部署 / 局域网与虚拟局域网 | [`docs/DEPLOY.md`](docs/DEPLOY.md) · [`docs/RUN-LAN.md`](docs/RUN-LAN.md) |
| 测试体系 | [`docs/TESTING.md`](docs/TESTING.md) |
| 无头遥测 / 连续测试 | [`docs/HEADLESS-TESTING.md`](docs/HEADLESS-TESTING.md) |
| 路线图 / 里程碑 / 已知边界 | [`docs/ROADMAP.md`](docs/ROADMAP.md) |
| 骨架阶段的实现取舍 | [`docs/decisions.md`](docs/decisions.md) |
| 给下一位 AI / 新贡献者 | [`docs/AI-ONBOARDING.md`](docs/AI-ONBOARDING.md) |

## 参与

- **上手（给下一位 AI / 贡献者）**：[`docs/AI-ONBOARDING.md`](docs/AI-ONBOARDING.md)
- **测试 / 提交**：`npm test` 206 用例全绿；`npm run check` 因 `room.js` 超行数预算当前失败（详见 ROADMAP 已知边界）。
- **报告问题**：[GitHub Issues](https://github.com/owofile/prism-tavern/issues)。
- **许可证**：[MIT](LICENSE)。

## 项目声明

本 README 与 `docs/` 中的模型 / 服务商 / 网关只是开发期实测过的样例，**不构成推荐或要求**；具体用哪家由你决定。`docs/` 中出现的 `DOC-xx` 是早期设计文档编号，仓库内以 `docs/` 与代码为准。

---

[badge-version]: https://img.shields.io/badge/version-0.1.0--alpha.2-blue?style=flat-square
[badge-node]: https://img.shields.io/badge/node-%E2%89%A520-brightgreen?style=flat-square
[badge-deps]: https://img.shields.io/badge/deps-0-informational?style=flat-square
[badge-alpha]: https://img.shields.io/badge/status-alpha-orange?style=flat-square
[badge-llm]: https://img.shields.io/badge/OpenAI-compatible-lightgrey?style=flat-square
[badge-license]: https://img.shields.io/badge/license-MIT-blue?style=flat-square
[tag]: https://github.com/owofile/prism-tavern/releases/tag/v0.1.0-alpha.2
[nodejs]: https://nodejs.org/
[llm-roles]: docs/LLM-ROLES.md