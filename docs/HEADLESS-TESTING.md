# 无头遥测与连续测试（Headless Telemetry & Continuous Testing）

统一入口：**一个脚本**跑所有套件（mock 单测 / 端到端 / 边界检查 / 真模型 live），每次运行写入 `data/headless-runs.jsonl` 便于追踪与复盘。无头 = 不依赖浏览器与真人，可直接后台跑、连续跑、定时跑。

> 为什么：之前测试散在 `npm test`、`npm run check`、`node scripts/play-live.mjs` 里，没有统一入口，也没有"哪次跑了什么、结果如何"的落盘记录。本脚本把**全部模块的功能**都纳入可一键复跑、可连续压测、可追溯的轨道。

## 1. 命令

```powershell
node scripts/headless.mjs                     # 默认：跑 mock 单测（unit）
node scripts/headless.mjs --suite unit        # 指定套件：unit|e2e|live|boundaries|verify-wb
node scripts/headless.mjs --suite unit --only dice,arbiter   # 只跑含关键字的测试文件
node scripts/headless.mjs --repeat 5          # 同一套件连续 5 次（stress 压测）
node scripts/headless.mjs --all               # boundaries+unit+e2e+verify-wb 顺序跑
node scripts/headless.mjs --list              # 模块×测试 追踪矩阵
node scripts/headless.mjs --report            # 查看最近 20 次运行遥测
node scripts/headless.mjs --watch 30          # 每 30s 跑一次 unit（长稳观察，Ctrl+C 停）
```

环境变量：`HEADLESS_DATA_DIR`（遥测落盘目录，默认 `./data`）、`HEADLESS_ONLY`（等价 `--only`，逗号分隔）。

退出码：任一回合失败 → 1，全绿 → 0。适合 CI。

## 2. 套件

| 套件 | 跑什么 | 耗时 | 依赖 |
|---|---|---|---|
| `unit` | `node --test test/*.test.js` | ~20s | 无（mock） |
| `e2e` | `flow-e2e.test.js`（真实 WS 客户端联调） | ~2s | 无（mock） |
| `boundaries` | `check-boundaries.mjs`（架构边界/文件体积） | ~1s | 无 |
| `verify-wb` | `verify-wb.mjs`（真模型生成一次微型世界书） | ~10s | LLM 配置 |
| `live` | `play-live.mjs`（无 mock 真跑团） | 4~8min | LLM 配置 |

`--all` = boundaries + unit + e2e + verify-wb（**不含 live**，live 单独跑避免长时间占住）。

## 3. 遥测落盘（`data/headless-runs.jsonl`）

每次运行一行 JSON：

```json
{ "ts":"...", "suite":"unit", "round":1, "repeat":5, "files":["./test/x.test.js"],
  "ok":true, "tests":165, "pass":165, "fail":0, "ms":20253, "status":0,
  "error":null, "node":"v24.15.0" }
```

- `tests/pass/fail` 只在 `node --test` 输出可解析时非空（unit/e2e）；脚本类套件只有 `ok`。
- `error`：失败时截取首个 `AssertionError` 或输出尾部，便于快速定位。
- **自限**：超 512 行只保留最近 256，磁盘占用钉死有界。

## 4. 模块 × 测试 追踪矩阵（当前）

`--list` 实时生成。含义：server 模块 → 被哪些 test 文件**直接 import**。直接 import 缺失不等于没测（见"间接覆盖"）。

| 模块 | 直接测试文件 | 备注 |
|---|---|---|
| ai-mate | ai-mate | |
| ai-telemetry | ai-telemetry, flow-e2e | |
| app | llm-manager, ws.integration | |
| arbiter | arbiter | |
| attributes | attributes, worldview-preset | |
| cards | cards, context | |
| config | gaps | |
| context | context, lobby, narrator-presets, world-map | |
| dice | dice | |
| emergence | emergence | |
| hub | persistence, room-list | |
| index | — | 进程入口胶水，不单测 |
| llm-manager | flow-e2e, llm-manager, observatory-wiring | |
| llm | llm-client | |
| lobby | — | **间接**：`installLobby` 经 `Room`，`lobby.test.js` 9 个 M8 用例覆盖 |
| log | log | |
| logger | logger | |
| narrator-presets | narrator-presets | |
| narrator | gaps | 规则降级模板叙事 |
| perception | flow-e2e, info-data, perception | |
| persistence | persistence | |
| protocol | gaps | 客户端消息校验 |
| ratelimit | ratelimit | |
| room | ai-mate, emergence, flow-e2e, info-data, lobby, persistence, world-map, world-templates, worldview-preset | |
| sequencer | ai-mate, emergence, flow-e2e, lobby, persistence, world-map, world-templates, worldview-preset | |
| state | arbiter, context, emergence, info-data, narrator-presets, perception, room-list, state | |
| tokens | gaps | token 粗估 |
| world-templates | world-templates | |
| worldbook-gen | world-map, worldview-preset, gaps | 分段生成（骨架 + 条目并行 + 批次重试） |
| worldbook | context, worldbook | |
| worldview | gaps | 世界观卡标准化（**含 goal 保桩修复**） |
| worldviews | lobby, worldview-preset | |
| ws | — | **间接**：`ws.integration` 真实 WebSocket 客户端 |

**直接覆盖 30/33**；`index` 为入口、`lobby`/`ws` 为间接覆盖 → **可测逻辑 100% 覆盖**。

## 5. 缺口说明

- `index.js`：进程入口，只做 bootstrap，不承载可测逻辑。
- `lobby.js`：mixin 挂到 `Room`（`installLobby`），由 `lobby.test.js` 的 M8 全流程用例经 `Room` 间接覆盖。
- `ws.js`：RFC 6455 实现，由 `ws.integration.test.js` 用真实客户端握手间接覆盖。

新增测试统一进 `test/gaps.test.js`（覆盖多个纯模块的补测文件）；每个新模块落地时，在 `--list` 里确认出现引用，否则视为缺测。

## 6. 连续测试（stress / 长稳）

```powershell
# 压测：unit 连跑 5 次，任何一次红即退出码 1
node scripts/headless.mjs --suite unit --repeat 5

# 长稳：每 30s 跑一次 unit，留跑过夜观察 flaky
node scripts/headless.mjs --watch 30

# 定向复现：只跑最近改动的模块
node scripts/headless.mjs --only emergence,worldview
```

压测结论写进每次运行的 `ok`/`fail` 计数与 `ms`，`--report` 可看最近趋势与失败率。

## 7. mock 测试 ≠ 真模型跑过

`unit`/`e2e`/`boundaries` 全是 mock，**不代表 AI 真跑过**。判定"AI 功能可用"需：

- `node scripts/verify-wb.mjs` —— 真模型生成微型世界书（~10s）
- `node scripts/play-live.mjs` —— 无 mock 真跑团（4~8min，验证裁决 `mode=model`、涌现、观测台增长）

详见 `docs/TESTING.md` 1.5 节。

## 8. 相关文件

- `scripts/headless.mjs` —— 无头运行器（本文档主体）
- `data/headless-runs.jsonl` —— 运行遥测（自限 512→256）
- `test/gaps.test.js` —— 补测文件（protocol/narrator/tokens/worldview/config）
- `docs/TESTING.md` —— 分层策略与 mock≠真跑
