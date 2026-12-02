# LLM 配置管理（管理页面）

## 目标
让项目在**运行时可配置**外部 LLM（baseURL / apiKey / model），无需改环境变量或重启，并提供**管理页面**方便配置与测试。内置常用 API 预设（含实测可用的），一键切换。

> 状态：**已实现**。`server/llm-manager.js`（L4）+ 管理 API + 前端「API 设置」面板。
> 注意：本文写的是**单套配置**阶段的设计；现在已演进为**多角色**（`narrator` / `attributes` 各自独立 client），路由与持久化结构见 `LLM-ROLES.md`。配置来源仍是「持久化文件 → 环境变量/`.env`」两级，本文的机制描述（脱敏、掩码保护、连通测试）继续有效。

## 背景
- 现状：`config.js` 只读环境变量 / `.env`，`index.js` 启动时 `createLlmClient` 固定一次，之后不可改。
- 问题：换模型 / 换 key / 换供应商都要改文件 + 重启，不友好。
- 目标：管理页面可视化配置 + 测试 + 激活，仲裁即刻使用新配置。

## 方案

### 1. 服务端：`server/llm-manager.js`（新，L3）
持有一个**可动态重配**的 LLM client，接口与 `createLlmClient` 返回对象一致（`enabled` / `model` / `chatJson`），因此 `hub/room/lobby/health` 无感知切换。

- `init()`：优先读持久配置 `data/llm-config.json`；无则回退 `config.llm`（env/.env）。
- `get()`：返回脱敏配置（apiKey 只留前后缀）。
- `set({baseUrl,apiKey,model})`：更新当前 client 并**持久化**到 `data/llm-config.json`。
- `test({baseUrl,apiKey,model})`：用临时 client 发一次最小请求，返回 `{ok, latency, error?}`。
- `listPresets()`：内置预设清单（见下）。
- `clear()`：清持久配置，回退 env/.env。

`chatJson` / `enabled` / `model` 始终代理到**当前激活** client，仲裁与属性模板生成即时生效。

### 2. 内置预设（快速填充）

权威来源是 `server/llm-manager.js` 的 `LLM_PRESETS`。**所有预设的 `apiKey` 一律留空**，由使用者填写；预设只负责把 baseURL/model 一次填对。

| 预设 id | baseURL | 模型 | 说明 |
|---|---|---|---|
| `xingchen` | `https://maas-api.cn-huabei-1.xf-yun.com/v2` | `spark-x2.6` | 短调用可用；长 prompt（属性模板）易超时，且不支持 `response_format` |
| `bailucode` | `https://bailucode.com/openapi` | `bailu-auto` | 私有化部署，需自备访问方式 |
| `sensenova` | `https://token.sensenova.cn/v1` | `sensenova-6.8-flash-lite` | 免费，短调用很快 |
| `tokenrhythm-neohorse` | `https://tokenrhythm.studio/v1` | `neohorse-1.5-flash-preview` | 免费，默认 narrator，带推理链 |
| `tokenrhythm-egg` | `https://tokenrhythm.studio/v1` | `egg-alpha-003` | 已于 2026-12 被服务商下线，不要再填 |
| `tokenrhythm-jev4b` | `https://tokenrhythm.studio/v1` | `NeoHorse-Jev-4B` | 决策模型，走 `/v1/decision` 特殊端点 |

预设仅作**快速填充**，用户可覆盖 key / 模型。

### 3. 管理 API（`app.js` 新增）
- `GET /api/llm` → 当前配置（脱敏）+ `enabled` + `model`。
- `PUT /api/llm` → body `{baseUrl,apiKey,model}` 更新并持久化；返回新配置。
- `POST /api/llm/test` → body `{baseUrl,apiKey,model}` 临时测试连通，返回 `{ok,latency,error}`。
- `GET /api/llm/presets` → 预设清单。
- `/api/health` 的 `llm` 字段改走 manager（`enabled/model` 动态）。

### 4. 前端：管理面板
- 入口：登录页顶栏 + 游戏顶栏各加一个「API 设置」按钮（或齿轮图标）。
- 弹层：预设下拉（选中即填充 baseURL/model）+ key 输入 + baseURL + model + 「测试连接」+「保存」+ 状态显示。
- 测试结果内联展示（成功显示延迟，失败显示错误）。
- 保存后刷新 `/api/health` 状态。
- key 输入框 `type=password`，不默认回填完整 key（脱敏）。

### 5. 持久化与安全
- 存 `data/llm-config.json`（`DATA_DIR` 下，与快照同目录），`mode: 0600`。
- **apiKey 明文存服务端**（用户显式要求管理页配置，需持久化才能免重输）；`GET /api/llm` 返回脱敏，不回传完整 key。
- 配置不写入 git（`data/` 已在 `.gitignore`）。

## 影响面
- 新增：`server/llm-manager.js`、`docs/LLM-CONFIG.md`。
- 改动：`server/llm.js`（`reconfigure`）、`server/app.js`（路由 + health 走 manager）、`server/index.js`（用 manager 替换固定 client）、`public/app.js`（管理面板）、`public/index.html`（按钮/弹层）、`public/style.css`（面板样式）。
- `hub/room/lobby` **不改**（manager 接口兼容 `enabled/model/chatJson`）。

## 验收
- L1：`GET /api/llm` 返回当前配置（脱敏）；`PUT` 后 `enabled/model` 更新，仲裁走新配置。
- L2：`POST /api/llm/test` 对可用预设返回 `ok:true`（如 xingchen），对坏 key 返回 `ok:false` + 错误。
- L3：管理页面可填充预设 → 测试 → 保存；保存后 health `llm.available=true`。
- L4：重启后配置仍生效（持久化）。
