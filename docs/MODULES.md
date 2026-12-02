# 模块地图

按文件列出职责、对外符号、允许的依赖、以及**明确不负责什么**。新增文件必须先在本文登记。

## 服务端

### `server/config.js`

- 职责：从环境变量读取配置，集中默认值。
- 导出：`config`。
- 依赖：无。
- 不负责：业务判断；不要在别处直接读 `process.env`。

### `server/state.js`（L0）

- 职责：房间状态工厂、实体创建、补丁解析/白名单/写入/不变量、快照投影。
- 导出：`createRoomState`、`createEntity`、`parsePointer`、`pointerOf`、`assertWritablePath`、`assertInvariants`、`applyPatch`、`publicView`、`PatchError`、`ENTITY_STATUS`、`ENTITY_KINDS`、`RULE_FIELDS`。
- 依赖：`node:crypto`。
- 不负责：seq、投递、叙事、模型。

### `server/log.js`（L0）

- 职责：追加事件日志、seq 分配、定长缓冲、缺口判定。
- 导出：`EventLog`（`append` / `since` / `recent` / `canReplay` / `oldestSeq`）。
- 依赖：无。
- 不负责：可见性过滤（在 room 层）。

### `server/protocol.js`（L0）

- 职责：客户端消息 JSON 解析与字段校验，未知类型拒绝。
- 导出：`parseClientMessage`、`ProtocolError`、`ACTIONS`。
- 依赖：无。
- 不负责：房间准入、业务规则。

### `server/narrator.js`（L0）

- 职责：规则降级时的模板叙事。
- 导出：`templateNarration(actions, state)`。
- 依赖：无。
- 不负责：调用模型、写状态。

### `server/cards.js`（L0）

- 职责：角色卡解析（PNG tEXt/iTXt、WEBP 尽力提取、JSON、CHARX/ZIP）、字段映射、世界书条目标准化。
- 导出：`parseCardBuffer(buffer, filename)`、`parseCardJson(raw)`、`normalizeCard(raw)`、`CardError`。
- 依赖：`node:zlib`、`node:path`。
- 不负责：运行时注入、激活匹配、状态写入。

### `server/worldbook.js`（L0）

- 职责：世界书条目标准化与激活筛选（常量条目、关键词、次级键、排序、预算）。
- 导出：`standardizeEntries`、`selectActiveEntries`。
- 依赖：`context.estimateTokens`（只读工具函数，保持 L0 单向）。
- 不负责：读取角色卡文件。

### `server/dice.js`（L0）

- 职责：可复现掷骰（FNV-1a 种子 + mulberry32）、能力修正、检定判定、requiresCheck 合法性。
- 导出：`hashString`、`rollDice`、`abilityModifier`、`abilityCheck`、`isValidCheck`。
- 依赖：无（纯函数）。
- 不负责：状态读取、仲裁编排（读取 attrs 在 arbiter）。

### `server/tokens.js`（L0）

- 职责：token 粗估（中日韩字符按 1.05、其余按 1/3.6 折算），用于上下文预算裁剪。
- 导出：`estimateTokens`。
- 依赖：无。
- 不负责：真实 tokenizer、计费。

### `server/emergence.js`（L0）

- 职责：世界涌现的**校验与落地**（新区域/新实体/人物关系），与 `patch` 完全独立的通道：强校验、限额（每 beat 区域≤3/实体≤4/关系≤6，全房区域≤24/实体≤48）、只增不删、孤岛区域拒绝。
- 导出：`validateEmerge`、`applyEmerge`、`installEmergence(Room)`。
- 依赖：`state.createEntity`、`logger`。
- 不负责：改 `patch` 白名单（仍锁死"只能改已存在实体字段"）、是否采纳（由 `room.commitEmerge` 结合检定结果决定）。

### `server/ai-telemetry.js`（L0）

- 职责：AI 遥测（观测台数据源）——统一记录 LLM 调用与流程事件（prompt 摘要/模型名/reasoning 思考链/耗时/用量/成败），内存环形缓冲 + JSONL 落盘自限。
- 导出：`createAiTelemetry`（`record` / `recent` / `onCall`）。
- 依赖：`node:fs`、`logger`。
- 不负责：**不记录 apiKey**；失败静默，不影响主流程。

### `server/narrator-presets.js`（L0）

- 职责：叙事预设管理——项目不内置任何预设文本，由使用者自行新增 system / user / assistant 预设；持久化启用状态与自定义内容。（机制上支持 `builtin: true` 内置项，若将来加入其 content 受保护。）
- 导出：`createNarratorPresets`（`list` / `enabledPresets` / `set` / `add` / `remove`）。
- 依赖：`node:fs`、`logger`。
- 不负责：提示词装配（在 `context.js`）、调用模型。

### `server/worldbook-gen.js`（L0）

- 职责：AI 世界书生成——把一段自由文本变成规范世界书（条目/关键词/常量/区域法则/地图/要人/主线），支持分段生成（骨架 + 条目并行 + 批次重试）。
- 导出：`generateWorldbook`、`validateGeneratedWorldbook`、`normalizeRegions` 等。
- 依赖：`worldbook.standardizeEntries`。
- 不负责：调用模型、落库（由 `lobby.js` 编排）。

### `server/world-templates.js`（L0）

- 职责：世界模板——把配置好的一整套世界（世界观文本 + 世界书 + 地图 + NPC 档案 + 属性模板）存为可复用模板，下次直接载入，免生成、离线可用。
- 导出：`WorldTemplates`（`list` / `save` / `apply` / `delete`）。
- 依赖：`node:fs`、`node:crypto`、`logger`。
- 不负责：协议、状态机、LLM 调用。

### `server/worldviews.js`（L0）

- 职责：内置预设世界观（含固定属性模板，跳过 LLM、离线可用），每个预设自带地图与起始区域。
- 导出：`PRESET_WORLDVIEWS`。
- 依赖：无。
- 不负责：属性模板校验（在 `attributes.validateAttributeTemplate`）。

### `server/persistence.js`（L0）

- 职责：审计与备份——事件日志 JSONL 落盘与轮转、房间快照原子写（tmp+rename）、启动恢复读取。
- 导出：`Persistence`（`init` / `appendEvent` / `readLog` / `writeSnapshot` / `loadSnapshot` / `listRoomIds`）。
- 依赖：`node:fs/promises`、`node:path`。
- 不负责：业务/状态机解释（快照语义由 room 解释，JSONL 仅作审计与轮转）。

### `server/ratelimit.js`（L0）

- 职责：令牌桶限流与违规窗口。
- 导出：`TokenBucket`、`createLimiter`。
- 依赖：无。
- 不负责：连接生命周期。

### `server/logger.js`（L0）

- 职责：结构化日志；默认仅 console，`configureLogger` 开启文件日志（按大小轮转、写盘串行化）；`flushLog` 关闭前落盘。
- 导出：`configureLogger`、`flushLog`、`log`。
- 依赖：`node:fs/promises`、`node:path`。
- 不负责：业务判断、日志内容语义。

### `server/attributes.js`（L0）

- 职责：属性维度标准化、购点成本、玩家属性校验、属性模板生成器（LLM/降级默认）、生成提示词。
- 导出：`DEFAULT_ATTRIBUTE_TEMPLATE`、`normalizeAttributeDefs`、`validateAttributeTemplate`、`buildAttributePrompt`、`attributeCost`、`validateAttributes`、`generateAttributeTemplate`、`abilityModifier`。
- 依赖：`dice.abilityModifier`（纯函数）。
- 不负责：读取状态、调用房间阶段（生成由 lobby 编排）。

### `server/worldview.js`（L0）

- 职责：世界观卡标准化（复用 `normalizeCard`）；attributes/attributePoints 初始为空，由属性模板生成后填充。
- 导出：`normalizeWorldview`、`worldviewSummary`。
- 依赖：`cards.normalizeCard`。
- 不负责：属性模板生成、状态写入。

### `server/perception.js`（L1）

- 职责：可见性谓词、知识交集、视角投影、叙事泄漏检测、受众白名单。
- 导出：`isVisible`、`knowledgeIntersection`、`findNarrationLeaks`、`projectStateForViewer`。
- 依赖：L0。
- 不负责：投递、事件生成、受众校验（受众校验在 arbiter）。

### `server/context.js`（L1）

- 职责：GM 提示词槽位装配、token 估算与预算裁剪、角色卡/世界书注入、已知秘密注入。
- 导出：`assembleContext`、`estimateTokens`、`OUTPUT_SCHEMA`。
- 依赖：L0（worldbook/cards 的纯函数）。
- 不负责：调用模型、写日志。

### `server/arbiter.js`（L2）

- 职责：硬规则、模型裁决请求、输出校验、数值裁剪、规则降级、按区组合并、受众校验。
- 导出：`hardRules`、`canAct`、`validateVerdict`、`sanitizePatch`、`sanitizeAudience`、`rulesOnlyVerdicts`、`arbitrateBatch`、`STATUS_ACTION_GATE`。
- 依赖：state/context/perception/narrator/protocol 的纯函数。
- 不负责：写状态、投递事件、分配 seq。

### `server/sequencer.js`（L2）

- 职责：按房间的动作队列与 beat 窗口，窗口结束回调 `onBeat(roomId, actions)`。
- 导出：`Sequencer`（`submit` / `flush` / `queueSize` / `cancelAll`）。
- 依赖：无。
- 不负责：仲裁与状态。

### `server/ai-mate.js`（L2）

- 职责：AI 队友——人格预设（激进/平和/谨慎/好奇 + 致敬角色）、系统提示词构造、行动生成（走 `narrator` 角色 LLM，失败降级默认观察行动）。
- 导出：`AI_PERSONALITIES`、`buildAIMateContext`、`generateAIAction`。
- 依赖：`state`、`llm`、`logger`。
- 不负责：房间成员管理（在 `room.addAIMate`）、仲裁（AI 行动走正常仲裁路径）。

### `server/lobby.js`（L3）

- 职责：M8 准备大厅 mixin（挂载到 `Room.prototype`）——phase 状态机、属性模板自动生成（调 LLM/降级默认）、角色创建、开局硬校验、结束/重开。
- 导出：`installLobby(Room)`。
- 依赖：worldview/attributes（L0 纯函数）、logger；仅通过 `this` 访问房间状态与广播。
- 不负责：协议校验、HTTP、模型调用细节（LLM 经 `this.llm.chatJson`）。

### `server/room.js`（L3）

- 职责：房间生命周期、成员、真值、日志、投递游标、回合推进、beat 结算编排、审计与快照、挂载 lobby mixin。
- 导出：`Room`、`RoomError`。
- 依赖：state/log/perception/arbiter/sequencer（由构造函数注入）、persistence（可选，注入）、lobby（mixin）。
- 不负责：协议校验、模型调用、HTTP。
- 持久化：`appendEvent` 追加审计 JSONL；成员加入/离开与定时器触发快照；`snapshotPayload`/`restoreFrom` 以快照为准（成员/实体由 createEntity 直接写状态，patch 重放无法重建）。

### `server/hub.js`（L3）

- 职责：连接上下文、握手/续传路由、房间创建与上限、心跳、限流入口、启动恢复。
- 导出：`Hub`。
- 依赖：room/sequencer/protocol/ratelimit、persistence（可选）。
- 不负责：裁决、渲染、静态文件。
- 恢复：`init()` 预载所有房间快照与最近审计事件；`getRoom` 创建房间后同步 `restoreFrom`；`close()` 落盘所有房间。

### `server/ws.js`（L3 基础设施）

- 职责：RFC 6455 服务端实现（握手、帧解析、分片、ping/pong、close）。
- 导出：`attachWebSocket`、`WsConnection`。
- 依赖：`node:crypto`、`node:events`。
- 不负责：JSON 语义。

### `server/llm.js`（L4）

- 职责：OpenAI 兼容客户端、base URL 归一化、超时与错误归一；`response_format` 可配置（默认 json_object，部分供应商不支持可置 null）。
- 导出：`createLlmClient`、`normalizeBaseUrl`。
- 依赖：`fetch`。
- 不负责：提示词、校验、重试策略（重试在 arbiter）。

### `server/llm-manager.js`（L4）

- 职责：LLM **多角色**运行时配置管理——`narrator`（仲裁/叙事）+ `attributes`（属性生成）各自独立 client（baseUrl/apiKey/model），动态切换、持久化 `data/llm-config.json`、内置预设、连通测试。顶层 `enabled/model/chatJson` 代理 narrator 保持兼容，`hub/room/lobby/health` 无感。
- 导出：`createLlmManager`、`LLM_PRESETS`、`LLM_ROLES`。
- 依赖：llm、logger。
- 不负责：仲裁、提示词（仲裁在 arbiter / 属性生成在 attributes+lobby）。

### `server/app.js`（L4）

- 职责：HTTP 静态服务、API、WS 升级、启动/关闭、持久化装配；LLM 管理路由（`GET/PUT /api/llm`、`POST /api/llm/test`、`GET /api/llm/presets`）。
- 导出：`createApp`。
- 依赖：hub/ws/config/llm-manager/persistence（llm 由调用方注入或内部建空 manager）。
- 不负责：业务规则。
- 持久化：`dataDir` 提供时创建 `Persistence` 并 `hub.init()` 预载恢复；`close()` 先落盘再关服务器。

### `server/index.js`（L4 入口）

- 职责：读配置、创建 llm manager、启动、心跳、信号处理。
- 依赖：app/config/llm-manager。
- 不负责：任何可复用逻辑。
- 持久化：数据目录默认项目根 `data/`（`DATA_DIR` 覆盖），快照间隔 `SNAPSHOT_INTERVAL_MS`。

## 前端

### `public/index.html`

分区固定为：入场页、准备大厅、顶栏、三栏（角色/地图、公共叙事、私密叙事）、行动条、各模态面板。新增面板必须先决定它属于哪一类信息通道。

### `public/app.js`

- 职责：WS 生命周期、消息分发、三通道渲染、地图绘制、叙事标记（`[位置]`）截取、渲染队列、会话持久化。
- 约束：零构建，不使用 `import`；所有 DOM 写入走 `textContent`（防 XSS）。
- 不负责：业务判定；不解析角色卡二进制（交给服务端 `/api/cards/parse`）。

### `public/status-bar.js`

- 职责：从叙事文本里解析紧凑状态标记（`[血量]120/200`、`【魔力 45/80】` 等），渲染成状态条 DOM。
- 约束：代码围栏内不解析；半截/非法标记原样留在正文；渲染零 `innerHTML`；同时导出 CommonJS 接口供测试用 `vm` 加载。

### `public/admin.html`

- 职责：GM 观测台单页（独立于玩家前端），轮询 `GET /api/ai-calls`，实时展示每个 AI 调用的 prompt/输出/思考链/耗时/用量与流程事件，带异常主动检测。
- 约束：仅配置 `OBSERVATORY_TOKEN` 时可访问。

### `public/style.css`

- 职责：暗色主题、三通道视觉区分、响应式。
- 约束：私密内容必须有独立视觉通道（左侧竖线 + 弱化底色 + 标记）。

## 脚本

### `scripts/check-boundaries.mjs`

- 职责：静态检查依赖方向、循环依赖、前端 import、文件行数预算。
- 运行：`npm run check`。
- 不负责：类型检查与运行时验证。

### `scripts/live-check.mjs`

- 职责：读取环境变量里的模型配置，跑一次真实房间流程，断言 `cause.mode === "model"`。
- 运行：`npm run check:live`（需网络与密钥）。
- 不负责：CI；默认不执行。

### `scripts/headless.mjs`

- 职责：无头统一入口——单测 / e2e / 边界检查 / 真模型 live 一个脚本跑，支持 `--repeat` 压测、`--watch` 长稳、`--list` 模块×测试追踪矩阵、`--report` 查看遥测；每次运行写 `data/headless-runs.jsonl`（自限）。
- 运行：`npm run headless`，详见 `docs/HEADLESS-TESTING.md`。

### `scripts/play-live.mjs`

- 职责：无 mock 完整真跑团，逐步打印真实世界书/属性/仲裁叙事/涌现/AI 行动，用于验证「AI 真的跑过」。
- 运行：`node scripts/play-live.mjs`（约 4~8 分钟，需 LLM 配置）。

### `scripts/verify-wb.mjs` / `scripts/verify-worldbook-live.mjs`

- 职责：真模型生成一次微型世界书（或校验已存世界模板），确认 `attributes` 角色与生成管线可用。
- 运行：`node scripts/verify-wb.mjs`（约 10s）。

### `scripts/deploy-device.ps1`

- 职责：把代码 + 世界模板 + 世界素材推送到自有设备，MD5 校验后解压、重启服务、健康检查。目标地址来自 `PRISM_DEVICE` 环境变量（默认 `kali@127.0.0.1`，因此仓库不含内网地址）。
- 运行：见 `docs/DEPLOY.md` 第 7 节。
