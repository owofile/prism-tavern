# 测试体系

## 1. 命令

```powershell
npm test          # node --test "test/*.test.js"
npm run check     # 架构边界检查 + 全部测试
npm run check:live  # 真实模型联调（需 LLM_* 环境变量，默认跳过）
```

CI/提交前最低要求：`npm test` 全绿。`npm run check` 目前会因 `server/room.js` 超出行数预算（728 行 > 该模块 700 行预算）而失败，这是待重构的已知项，与测试本身无关。

## 1.5 mock 测试 ≠ 真模型跑过（重要）

`test/flow-e2e.test.js` 等端到端用例使用**假 fetch + 写死响应**，只验证后端管线与状态机是否正确，**不代表 AI 真的跑过**。判定"AI 功能可用"必须用真模型证据：

| 目的 | 命令 | 说明 |
|---|---|---|
| 管线正确性 | `npm run check` | mock，秒级，验证状态机/校验/协议 |
| 模型角色可用 | `node scripts/verify-wb.mjs` | 真模型生成一次微型世界书，约 10s |
| 完整真跑团 | `node scripts/play-live.mjs` | 无 mock，真调 narrator + attributes，约 4~8 分钟，逐步打印真实世界书/属性/仲裁叙事/涌现/AI 行动 |

真跑验证要点：世界书条目数与地图地名是否贴合输入、属性维度是否主题化、裁决 `mode` 是否为 `model`（`rules-only` 表示降级）、是否触发涌现、观测台统计是否增长。

**注意**：`play-live.mjs` 是独立进程，它把调用写入 `data/ai-calls.jsonl`，但**不会进入正在运行的服务内存**，要观测台看到需重启服务回填；真实 WS 对局的遥测是进程内实时可见的。

## 2. 分层策略

| 层 | 方式 | 目标 |
|---|---|---|
| 单元 | 直接 import 纯函数 | 状态机、补丁、协议、感知、仲裁、卡片解析 |
| 集成 | `createApp({port:0})` + 真实 WebSocket 客户端 | 握手、seq、续传、区域隔离、限流 |
| 真实模型 | `scripts/live-check.mjs` | 模型模式端到端，断言补丁落地 |
| 架构 | `scripts/check-boundaries.mjs` | 依赖方向、循环、文件体积 |

前端不做自动 UI 测试；渲染逻辑靠人工截图验证（Chrome headless 可用）。业务正确性必须在服务端测试覆盖。

## 3. 用例矩阵

| 文件 | 覆盖 |
|---|---|
| `test/state.test.js` | 补丁白名单、不变量、规则字段、快照投影 |
| `test/log.test.js` | seq 单调、缓冲裁剪、缺口判定 |
| `test/perception.test.js` | 五种受众、exclude、知识交集、泄漏、秘密实体投影 |
| `test/arbiter.test.js` | 状态门禁、跨区、输出校验、数值裁剪、规则裁决 |
| `test/move.test.js` | 移动目的地解析（相邻约束）、AI 瞬移拦截、`[位置]` 标记 |
| `test/cards.test.js` | PNG/JSON/CHARX 解析、字段映射、坏输入 |
| `test/worldbook.test.js` | 条目标准化、常量/关键词/次级键、预算裁剪 |
| `test/ratelimit.test.js` | 令牌桶容量、补速、违规计数 |
| `test/ws.integration.test.js` | 握手、beat、seq 一致、区域隔离、缺口快照 |
| `test/lobby.test.js` | 准备大厅 phase 状态机、属性模板、开局硬校验 |
| `test/attributes.test.js` | 属性维度标准化、购点成本、模板校验 |
| `test/dice.test.js` | 可复现掷骰、能力修正、检定合法性 |
| `test/emergence.test.js` | 涌现校验/落位/上限/孤岛拒绝/检定采纳 |
| `test/world-map.test.js` | 区域标准化、世界书地图替换、上下文地图注入 |
| `test/world-templates.test.js` | 世界模板存取与复用 |
| `test/worldview-preset.test.js` | 预设世界观应用与属性模板 |
| `test/narrator-presets.test.js` | 叙事预设自定义增删改、启用开关、注入与顺序 |
| `test/ai-mate.test.js` | AI 队友创建、上下文、行动生成与降级 |
| `test/ai-telemetry.test.js` | 遥测环形缓冲、落盘自限、脱敏 |
| `test/llm-manager.test.js` | 多角色配置、预设、脱敏与掩码保护 |
| `test/llm-client.test.js` | OpenAI 兼容客户端、baseURL 归一化 |
| `test/observatory-wiring.test.js` | 观测台 token 鉴权与路由 |
| `test/info-data.test.js` | 关系图 co 过滤、秘密实体不入图 |
| `test/room-list.test.js` | 房间摘要聚合与脱敏 |
| `test/persistence.test.js` | 审计 JSONL、快照恢复 |
| `test/flow-e2e.test.js` | 全流程端到端（真实 WS 客户端，mock 模型） |
| `test/gaps.test.js` | 多纯模块补测（protocol/narrator/tokens/worldview/config） |
| `test/status-bar.test.js` | 叙事状态标记解析（状态条 / 保护区间 / 降级） |

## 4. 集成测试的写法

```js
const app = await createApp({ port: 0, host: '127.0.0.1', beatWindowMs: 100 });
t.after(() => app.close());

const a = await Client.connect(`ws://127.0.0.1:${app.port}/ws`);
const welcome = await a.join('r_test', '爱丽丝', 'session-aaaa-1');
```

`Client` 是测试内的极简封装：

- `waitFor(type, predicate?, timeout?)`：先查已收队列，再挂等待者；超时抛错。
- 断言用 `node:assert/strict`，不要引入断言库。
- 时间相关的断言不要用固定 `sleep` 推时序，用 `waitFor` 等事件；只有“断言没有收到”才允许短 sleep。

## 5. 固定装置（fixtures）

不提交二进制测试文件，全部在测试里现场构造：

- **PNG**：写签名 + `IHDR` + `tEXt`（`keyword\0base64`）+ `IEND`；CRC 可置 0，解析器不校验。
- **ZIP/CHARX**：本地文件头 + 数据（`zlib.deflateRawSync`）+ 中央目录 + EOCD；`card.json` 放角色卡。
- **WEBP**：构造 RIFF 容器，卡数据放在 `tEXt`/`EXIF` 块内，断言尽力解析路径。

新增格式时，先写一个“最小合法文件”构造器，再写解析分支。

## 6. 真实模型联调

`scripts/live-check.mjs` 从环境变量读取：

```powershell
$env:LLM_BASE_URL="https://tokenrhythm.studio/v1"
$env:LLM_API_KEY="<你的key>"
$env:LLM_MODEL="neohorse-1.5-flash-preview"
npm run check:live
```

脚本行为：

1. 启动服务端（注入 llm 客户端），创建两客户端加入同一房间。
2. 提交一个 `speak` 动作，等待 `action_resolved`。
3. 断言 `cause.mode === "model"`，且事件带叙事文本。
4. 输出耗时、tokens（若供应商返回 usage），失败时打印模型原始输出片段。

密钥只从环境变量读取，不落盘、不进仓库。

## 7. 回归清单

改动以下模块时，必须同步跑对应用例，并在 PR/提交信息里写明：

| 改动 | 必跑 |
|---|---|
| `state.js` | state + arbiter + 集成 |
| `log.js` / `room.resume` | log + 集成 |
| `arbiter.js` | arbiter + 集成 |
| `perception.js` | perception + 集成 |
| `cards.js` / `worldbook.js` | cards + worldbook |
| `protocol.js` | 集成 |
| 依赖方向 | `npm run check` |

## 8. 失败排查顺序

1. `npm test` 先定位单元失败，不要先看集成。
2. 集成超时先看服务端 `error` 消息与 `rooms[].seq`（`/api/health`）。
3. seq 不连续：检查是否在 `appendEvent` 之外手动改过 `state.seq`（禁止）。
4. 视角泄漏：先看事件的 `audience`，再看投影函数，最后才怀疑模型提示词。
5. 模型模式一直是 `rules-only`：看服务端日志、`/api/health` 的 `llm.available`、以及 `LLM_BASE_URL` 是否被自动补 `/v1` 后仍正确。
