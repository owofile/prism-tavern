# 架构总览

本文是所有实现的唯一权威说明。代码与本文冲突时，先改文档再改代码，不允许“代码先跑起来再说”。

## 1. 系统形态

单个 Node 进程承载四类能力，全部零依赖：

```
┌──────────────────────────────────────────────┐
│ prism-tavern (node server/index.js)           │
│                                               │
│  HTTP ── public/ 静态前端（零构建）            │
│    │                                          │
│    ├── /api/health  /api/config               │
│    ├── /api/cards/parse  角色卡解析            │
│    └── /ws  WebSocket                         │
│                                               │
│  WS ── hub（连接/房间路由）                    │
│         └── room（成员/真值/日志/投递）        │
│              ├── sequencer（beat 合并）        │
│              └── arbiter（硬规则/模型/校验）   │
│                                               │
│  LLM ── llm.js（OpenAI 兼容代理）              │
└──────────────────────────────────────────────┘
```

浏览器只与自家服务端通信。模型密钥只存在于服务端进程，前端拿不到。

### 1.1 目录结构

```
prism-tavern/
├─ server/            服务端（Node 20+，零依赖）
│  ├─ index.js        入口：读配置、建 llm manager 与遥测、启动、信号处理
│  ├─ app.js          HTTP 静态服务、/api/*、WS 升级、启动/关闭
│  ├─ ws.js           最小 RFC 6455 实现（文本帧、分片、ping/pong）
│  ├─ hub.js          连接管理、房间路由、心跳、握手超时、房间列表、启动恢复
│  ├─ room.js         房间：成员、真值、事件日志、投递游标、beat 结算编排
│  ├─ lobby.js        准备大厅 mixin：phase 状态机、属性模板生成、开局校验
│  ├─ protocol.js     客户端消息校验（白名单式，未知类型拒绝）
│  ├─ state.js        补丁白名单、不变量、快照投影
│  ├─ log.js          追加事件日志、seq、缓冲与缺口判定
│  ├─ sequencer.js    动作排队与 beat 合并
│  ├─ arbiter.js      硬规则 / 模型裁决 / 输出校验 / 数值裁剪 / 规则降级
│  ├─ perception.js   可见性谓词、知识交集、视角投影、泄漏检测
│  ├─ context.js      上下文槽位装配、token 预算、OUTPUT_SCHEMA
│  ├─ narrator.js     规则降级时的模板叙事
│  ├─ dice.js         可复现掷骰（FNV-1a 种子）
│  ├─ emergence.js    世界涌现校验/落地（新区域/NPC/关系）
│  ├─ attributes.js   属性维度标准化、购点、属性模板生成
│  ├─ worldview.js / worldviews.js   世界观卡标准化 / 内置预设
│  ├─ worldbook.js / worldbook-gen.js 世界书条目与 AI 世界书生成
│  ├─ world-templates.js   世界模板（存了就能复用，免生成）
│  ├─ ai-mate.js      AI 队友人格与行动生成
│  ├─ ai-telemetry.js AI 遥测（观测台数据源）
│  ├─ narrator-presets.js  叙事预设（提示词注入）
│  ├─ llm.js / llm-manager.js   OpenAI 兼容客户端 / 多角色运行时配置
│  ├─ persistence.js  审计 JSONL 与快照恢复
│  ├─ logger.js       结构化日志（按大小轮转）
│  ├─ tokens.js       token 粗估
│  ├─ ratelimit.js    令牌桶限流
│  └─ config.js       环境变量与 .env
├─ public/           零构建前端（原生 JS + CSS，无打包器）
│  ├─ index.html     入场页 / 准备大厅 / 三通道布局 / 各面板
│  ├─ app.js         WS 客户端、渲染、地图绘制、自调度渲染队列
│  ├─ status-bar.js  叙事状态标记解析与状态条
│  ├─ admin.html     GM 观测台（独立页面）
│  └─ style.css
├─ test/             node:test 单元与集成测试（含真实 WebSocket 联调）
├─ scripts/          边界检查 / 无头测试 / 真模型联调 / 设备部署
├─ docs/             专题文档
├─ data/             运行时生成（快照/审计/LLM 配置/世界模板），已 gitignore
├─ logs/             运行时日志，已 gitignore
├─ .env.example      环境变量模板
└─ .env              你的真实配置，已 gitignore
```

每个文件负责与不负责什么，见 `docs/MODULES.md`。

## 2. 分层与依赖方向

依赖只能自上而下，反向依赖由 `scripts/check-boundaries.mjs` 拦截，`npm run check` 失败即不允许合并。

```
L0  纯数据/工具      state.js  log.js  narrator.js
                     cards.js  worldbook.js  ratelimit.js  protocol.js
                     ↑ 不导入本项目任何模块（除 Node 内置）

L1  领域服务         perception.js  context.js
                     ↑ 只能导入 L0

L2  编排            arbiter.js  sequencer.js
                     ↑ 只能导入 L0/L1

L3  运行时          room.js   hub.js
                     ↑ room 可导入 L0-L2；hub 可导入 room/sequencer/protocol

L4  进程入口        app.js  index.js  config.js  llm.js
                     ↑ 只被 index 使用；app 不导入 index
```

禁止清单（脚本会检查）：

- L0/L1 导入 `room/hub/app/index`。
- `room.js` 导入 `hub/app/index`。
- `arbiter.js` 导入 `room/hub/app/index`（它只接收 room 作为上下文字段，不反向依赖运行时）。
- 任意循环依赖。
- `public/app.js` 出现 `import`（零构建前端没有模块加载器）。

## 3. 数据流

### 3.1 一次动作

```
浏览器 action.submit
   │
   ▼
hub.dispatch ── 协议校验 protocol.js
   │
   ▼
room.submitAction ── 身分校验 / 回合校验 / 入队
   │
   ▼
sequencer ── beat 窗口合并（默认 1200ms）
   │
   ▼
room.resolveBeat
   │
   ├── arbiter.hardRules    失败 → action.rejected（不产生模型调用）
   │
   ├── arbiter 模型裁决     llm.chatJson → validateVerdict → sanitizePatch
   │        └── 失败 → rulesOnlyVerdicts + templateNarration（降级可见）
   │
   ├── room.appendEvent     applyPatch（白名单/不变量）→ log.append（分配 seq）
   │
   └── room.deliver         逐成员可见性过滤 → 逐成员推进游标 → 必要时推快照
```

### 3.2 一次连接

```
浏览器 WS open
   │  hello {roomId, token, sessionId, name, card?}
   ▼
hub.join ── 房间口令 → room.addMember（首人为房主）→ welcome（全量快照）
   │
   │  resume {lastSeq}
   ▼
room.resume
   ├── lastSeq >= 当前 seq          → 什么都不发
   ├── 缺口在事件缓冲内              → 逐条重放（按可见性过滤）
   └── 缺口超出缓冲                  → 下发 snapshot 全量重置
```

客户端只处理 `seq > lastSeq` 的事件，处理成功才写回 `localStorage`。

### 3.3 状态投影

```
state（服务端唯一真值，含 knowledge）
   │
   ├── projectStateForViewer(viewer)
   │      实体按 flags.secret / knownSecrets 过滤
   │      knowledge 永不下发
   │
   └── snapshot / welcome
```

`publicView(state)` 保留给测试与无视角场景；线上投递必须走 `projectStateForViewer`。

## 4. 并发模型

单进程、单事件循环，没有多线程。需要明确的三条时序：

1. **beat 串行**：`room.resolving` 为真时新动作进 `room.queue`，当前批次结束后按序补跑。同一房间的补丁不会交错。
2. **补丁原子**：`applyPatch` 在事件追加前同步执行，失败则整批回滚（在克隆上校验的只有模型数值裁剪，真正落地是同步抛错）。
3. **投递顺序**：先写日志再投递。`seq` 由日志分配，成员游标按实际发送推进，不跳号。

## 5. 失败与降级

| 失败点 | 行为 | 可见性 |
|---|---|---|
| 协议消息非法 | `error` 回执，不入业务层 | 前端 toast |
| 房间口令错误 | `error` + 关闭连接（1008） | 入场页提示 |
| 硬规则驳回 | `action.rejected`，零模型调用 | 前端 toast + 具体原因 |
| 模型超时/不可解析 | 重试一次 → 纯规则裁决 | `notice.degraded` + 事件 `cause.mode` |
| 模型补丁非法 | 同上次重试 → 降级；补丁不落地 | 事件里带 `mode` |
| 补丁落地失败 | 追加无补丁事件，叙事保留并标注 | 事件文本带拒绝原因 |
| 续传缺口过大 | 全量快照 | 前端无感 |

降级必须是可见的：任何“规则裁决”的叙事都带模板前缀与 `cause.mode="rules-only"`，前端显示徽标。

## 6. 扩展点

新增能力时只允许在这几个位置落点，避免横切改动：

| 需求 | 落点 |
|---|---|
| 新动作类型 | `protocol.ACTIONS` + `arbiter.STATUS_ACTION_GATE` + 前端下拉 |
| 新房间规则 | `state.RULE_FIELDS` + `writeSet` 校验 + 前端设置面板 |
| 新受众类型 | `perception.isVisible` + 协议文档 + 测试 |
| 新事件类型 | `room` 里显式 `appendEvent`（类型必须在 PROTOCOL.md 登记） |
| 新模型供应商 | `llm.js` 内适配，业务层不感知 |
| 新角色卡格式 | `cards.js` 的 `parseCardBuffer` 分支 + fixtures 测试 |
| 新前端面板 | `public/index.html` 分区 + `app.js` 渲染函数，不引入构建 |

## 7. 不变量（架构级）

这些一旦破坏就是架构事故，测试与边界脚本负责兜底：

1. 前端没有任何字段能决定“角色是否活着”，一切以服务端快照为准。
2. 模型永远不直接写状态，只能产出补丁提案。
3. 补丁路径必须命中白名单，实体必须存在，数值必须满足不变量。
4. `knowledge` 不出服务端；投影只输出可见结果。
5. `seq` 只由 `EventLog` 分配；房间不得自行编号。
6. 事件日志只追加，不修改、不删除（内存缓冲裁剪除外）。
7. 角色卡文本永远不会进入判定路径，只能进入叙事上下文槽位。

### 7.1 约束与落地位置

每条不变量在代码里的强约束点（排查"为什么被拦"时的索引）：

| 约束 | 位置 |
|---|---|
| 补丁是状态变更的唯一形式 | `state.applyPatch`，房间内所有变更走它 |
| 模型输出不能直接改状态 | `arbiter.validateVerdict` + `sanitizePatch` |
| 硬规则驳回不产生模型调用 | `arbiter.hardRules` 先于 beat 内模型调用 |
| AI 不能瞬移 | `sanitizePatch` 丢弃跨区 `regionId` 变更；`OUTPUT_SCHEMA` 禁止模型输出位置 patch |
| 可见性由受众描述决定 | `perception.isVisible`，事件携带 `audience` |
| 公共叙事不泄露个体秘密 | `perception.knowledgeIntersection` + 泄漏断言 |
| 序号是房间级，可见性是玩家级 | `room.deliver` 逐成员过滤、逐成员推进游标 |
| 缺口过大下发快照 | `log.canReplay` + `room.resume` |
| 涌现走独立通道 | `emergence.js` 强校验 + 限额 + 只增不删，patch 白名单不变 |
| 降级必须可见 | 规则裁决事件带 `cause.mode="rules-only"`，前端显示徽标 |
| 流式渲染自调度并退避 | `public/app.js` 的 `createRenderQueue`（不用 rAF） |
