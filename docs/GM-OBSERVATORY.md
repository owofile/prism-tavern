# GM 观测台 / AI 遥测（Observatory & Telemetry）

## 目标
把"黑箱"的 AI 流程变成可观测：复盘与排障时，能看到**每一个 AI**（主叙事/仲裁 narrator、属性 attributes、AI 队友行动）以及**真人玩家动作、阶段流程**的完整输入与输出——含发给模型的 prompt、模型原始返回、reasoning 思考链、耗时、用量、成败与错误。一个类监控系统的后台页面，实时滚动展示，便于理解行为、发现问题。

## 一、AI 队友自动就绪（修复"AI 不创建角色"）
现状：`onlinePlayers()` 排除 AI，真人不卡；但 AI 队友从不 `createRole`，`attrs` 空、无 `personality`，导致属性查看/行动上下文/复盘不完整。

方案（程序化 + 可选 LLM 润色）：
- 触发点：进入 `creating`（属性模板就绪）后，`generateAttributes` 末尾自动为每个 `aiMates` 补建角色。
- 属性分配：按模板 `attributePoints` 预算在 `[min,max]` 线性均摊（预算优先给前几维，保证合法 `validateAttributes`）。
- 性格/外貌：取人格预设（激进/平和/谨慎/好奇）的描述性文案；可选走 narrator 生成更自然短句（降级用预设文案）。
- 走 `createRole`（复用校验/事件），使 AI `created=true`、属性进实体。
- 保证幂等：仅对 `!member.created` 的 AI 执行。

## 二、遥测层（`server/ai-telemetry.js`，L0）
统一记录"生成事件"，双来源：
- LLM 调用（来自 `llm.chatJson` 埋点）
- 流程事件（真人提交、阶段切换、仲裁裁决结果——来自 room/arbiter 主动上报）

记录字段（每条 `entry`）：
| 字段 | 说明 |
|---|---|
| `id` `ts` | 递增序号、时间戳 |
| `roomId` | 房间 |
| `kind` | `llm` / `action` / `phase` / `verdict` |
| `role` | narrator / attributes（llm 类） |
| `purpose` | arbiter / ai-mate / worldbook / attributes / player-action ... |
| `actorId` | 触发者（玩家/AI 实体） |
| `model` | 模型名 |
| `ms` | 耗时 |
| `ok` `error` | 成败、错误摘要 |
| `in` | 发给模型的 messages（每条 content 截断，默认 2000 字/条） |
| `out` | 模型返回 content（截断 4000 字） |
| `reasoning` | `message.reasoning_content`（若有，思考链，截断） |
| `usage` | tokens（prompt/completion/total） |

存储：
- 内存环形缓冲（默认 300 条，`recent({roomId,kind,after,limit})`）。
- 落盘 `data/ai-calls.jsonl`（JSONL）。**自限而非无限追加**：累计字节超 `maxBytes`（默认 4MB）时，用内存环形缓冲（最近 `capacity` 条）重写整个文件，磁盘占用钉死有界；启动时读文件尾部回填内存。
- `nextId` 作为轮询游标。

## 三、LLM 埋点（`server/llm.js` + `llm-manager.js`）
- `createLlmClient(cfg)` 增 `cfg.role` 与可选 `cfg.onCall(meta)`。
- `chatJson({ messages, temperature, telemetry })`：计时、取 `data.choices[0].message`（含 `content`/`reasoning_content`/`usage`），成功/失败都回调 `onCall`。`telemetry` 由调用方传入 `{ roomId, purpose, actorId }`。
- `llm-manager`：`createLlmClient` 时带 role + 注入全局 `onCall`（转发到 telemetry）。`role(id)` 客户端各自带 role 标签。
- 调用点补 `telemetry`：arbiter（purpose=arbiter）、ai-mate（ai-mate）、lobby 世界书（worldbook）、attributes（attributes）。
- 注意：只记录 prompt/输出，**不记录 apiKey**；messages 截断防膨胀。
- **瞬时故障自动重试一次**：`chatJson` 对外是带重试的版本，对 `fetch failed`/network/socket/`llm-empty`/429/5xx 重试一次；**超时与 aborted 故意不重试**（模型本身慢，重试只会让回合等待翻倍）；401/模型下线/无权限等确定性错误不重试。`chatJsonOnce` 暴露不重试的单次调用供诊断。

## 四、流程事件上报（room/arbiter）
- `submitAction` 提交真人/AI 行动 → `telemetry.record({kind:'action', purpose:'player-action'/'ai-action', actorId, intent, kind})`。
- 阶段变化（`broadcastPhase`）→ `{kind:'phase', phase}`。
- 仲裁结果（`resolveBeat`）→ `{kind:'verdict', mode, 拒绝数, narration 摘要}`。

## 五、后台接口与页面
- `GET /api/ai-calls?token=&roomId=&kind=&after=&limit=` → `{ nextId, entries }`。
  - **鉴权**：`config.observatoryToken`（env `OBSERVATORY_TOKEN`）。未配置 → 接口与页面返回 403/禁用（默认关，避免 prompt/私藏泄露）。
- `GET /admin` → `public/admin.html` 单页（无框架，轮询 `setInterval` 2s，`after=nextId` 增量）。
  - 顶部：房间筛选、kind 筛选、暂停/清空、自动刷新开关、连接状态。
  - 主体：时间倒序卡片流，每条可展开看 输入 messages / 模型输出 / reasoning / usage / 耗时 / 错误。
  - 实时：新到达高亮；错误红色；narration/verdict 摘要内联。
  - **异常主动检测**：观测台不是流水账，会自己揪问题。`detectProblem` 对每条记录归类——
    | 级别 | 触发条件 | 标签 |
    |---|---|---|
    | err | `ok=false` 且含 timeout/abort | 超时 |
    | err | `ok=false` 且含 http-4xx/5xx | 模型报错 |
    | err | 其他 `ok=false` | 失败 |
    | warn | 裁决 `mode=rules-only` | 规则降级（叙事掉成模板） |
    | warn | 成功但 `ms > 30000` | 慢响应 |
    | warn | 属性来源 `default` | 属性降级（AI 生成失败回退默认） |
    问题卡片红/橙高亮 + ⚠ 徽章 + 展开显示原因；顶部告警横幅汇总「检测到 N 个错误 · M 个降级（最近：xxx）」；可勾「只看异常」过滤流水。
- 页面独立于玩家前端，不进游戏三栏，避免干扰，也不泄露给普通玩家。

## 六、复盘入口（游戏内，轻量）
- 房主在「面板」或结束页可看本局摘要：AI 行动统计、关键裁决、错误计数（取自遥测按 roomId 聚合）。完整逐条在 /admin。

## 七、移动端三栏主导航 Tab（顺带，前一批遗留）
- `@media(max-width:760)`：`.layout` 三栏改单栏 + **底部 Tab 栏**（叙事 / 角色·地图 / 私密 / 面板）。当前 Tab 显示对应 panel，其余隐藏；叙事默认、始终可快速切回。桌面三栏不变。
- Tab 切换 JS 控制 `data-tab` 显隐，记忆上次选择。

## 八、体积 / 隐私 / 性能
- prompt/response 截断；环形 300；落盘轮转。
- 监控默认关闭，须设 token 才开启；仅 LAN 或反代保护。
- 埋点异步、失败静默（不影响主流程）。

## 九、实施顺序（按节奏）
1. 遥测模块 + llm/manager 埋点 + 调用点 context（地基）。
2. AI 队友自动就绪。
3. 流程事件上报 + `/api/ai-calls` + token 鉴权。
4. `/admin` 监控页。
5. 复盘聚合 + 移动端三栏 Tab。
6. 测试 + 边界 + 文档。

## 影响面
- 新增：`server/ai-telemetry.js`、`public/admin.html`(+css/js)、`test/ai-telemetry.test.js`、本文档。
- 改动：`llm.js`、`llm-manager.js`、`arbiter.js`、`ai-mate.js`、`lobby.js`、`room.js`、`app.js`（埋点/路由/鉴权）、`config.js`（OBSERVATORY_TOKEN）、`public/app.js`（移动端 Tab、复盘入口）。
