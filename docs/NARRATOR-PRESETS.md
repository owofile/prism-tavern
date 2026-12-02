# 叙事预设（Narrator Presets / 提示词注入）

## 目标
让主 API（narrator，负责仲裁 + 叙事）按使用者的偏好调整叙事风格 / 沉浸度 / 输出约束。提供一套**预设管理面板**：项目**不内置任何预设文本**，预设内容全部由使用者自行编写，房间内**所有用户**均可随时新增 / 编辑 / 删除 / 启用 / 停用，不限房主，改动实时生效。

> 说明：本功能是一个通用的提示词注入框架。使用者可在此放置任何想让主 API 遵守的 system 指令或 few-shot 对话对（例如叙事口吻、格式约束、避免跳出的提醒等）。项目本身不提供、也不内置任何第三方提示词内容。

## 背景
- 本项目的仲裁主 API 输出 JSON（`verdict/narration/...`），其中 `narration` 须为沉浸叙事正文。`narrator-presets` 允许在 system 顶部追加自定义指令、或以 few-shot 对话对（user/assistant）预填充，约束模型的叙事方式。
- 其他 AI（属性生成 attributes、AI 队友行动）为**功能性质**，走各自客户端，不经过本注入通道，避免约束错位。

## 内置预设
**无。** `BUILTIN_NARRATOR_PRESETS = []`。出厂时预设列表为空，需要使用者在面板里自行新增。

> 机制保留对 `builtin: true` 项的支持：若将来内置预设，其 `content` 受保护（可停用，不可删/改），以保证 few-shot 配对顺序稳定；`list()` 中内置按定义顺序在前、自定义按加入顺序在后，均不重排。

## 设计

### 1. 模块（`server/narrator-presets.js`，L0）
- `list()`：内置在前 + 自定义在后，保持顺序（few-shot 顺序敏感，不可重排）。
- `enabledTexts()`：启用项的纯文本数组（兼容用途）。
- `enabledPresets()`：启用项的 `{ role, content }` 数组（按顺序），供按角色分流注入。
- 自定义预设：用户可新增 / 编辑 / 删除，支持 `system / user / assistant` 角色。
- 内置保护：`set` 对内置项仅可改 `enabled`，`content` 不可篡改；`remove` 拒绝内置；`add` 拒绝重复 id。
- 持久化：`data/narrator-presets.json`，保存 `custom` 列表与各 `enabled` 状态（权限 0600，已 gitignore）。

### 2. 注入（`server/context.js` `assembleContext`，按 role 分流）
- 参数 `narratorPresets`：`{ role, content }` 数组（兼容字符串数组，视为 `system`）。
- `role=system` → 拼接进 **system prompt 顶部**（预设文本在最前，后接【世界规则/世界观/角色设定/当前真值/世界书/故事摘要/人物记忆/人际关系/可见事件/待裁决动作/输出要求】等正文槽位）。
- `role=user|assistant` → 作为 **few-shot 预填充对话对**，插入 `messages` 中 `system` 之后、最终裁决指令 `user` 之前（顺序：system → user… → assistant… → final user）。
- system 文本与预填充文本**一并计入 token 预算**（超预算从最旧可见事件裁剪）。
- 返回：`{ tokens, dropped, worldbook, text, messages }`，`messages` 即最终发给模型的对话。

### 3. 仅注入主 API（narrator）
- 仅 `arbiter.js` 的 `requestModelVerdict`（仲裁/叙事主流程）调用 `assembleContext`，并传入 `room.narratorPresets.enabledPresets()`。
- `attributes` 属性生成、AI 队友行动生成走各自客户端，不经过 `assembleContext` 的预设注入。

### 4. 传递链
- `app.js` `createNarratorPresets({ dataDir })` → `Hub`（持有） → 创建 `Room` 时传入 → `Room.narratorPresets` → `arbiter` 仲裁时读取。

### 5. HTTP 路由（`server/app.js`，无角色鉴权，全员可管）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/narrator-presets` | 列出全部预设（含 role / builtin / enabled） |
| PUT | `/api/narrator-presets` | 编辑（`{id, enabled?, content?, name?}`，内置仅可改 enabled） |
| POST | `/api/narrator-presets` | 新增（`{id, name, content, role?}`） |
| DELETE | `/api/narrator-presets` | 删除（`{id}`，内置拒绝） |

### 6. 前端（`public/`）
- 顶栏「叙事预设」按钮 → 模态面板：逐条列出（名称 + `自定义 · 系统/用户/助手` 角色标签 + 启用开关 + 内容框），底部为「新增预设」表单（ID / 名称 / 内容）。
- 自定义预设内容可编辑、可删除；启用状态改动实时生效。
- 预设注入的是主 API（仲裁/叙事）的 system / few-shot，仅影响该主 API 的叙事，不改动裁决结构。

## 使用
1. 进入房间，点顶栏「叙事预设」。
2. 在「新增预设」填写 ID / 名称 / 内容（角色默认 system），新增后可随时编辑内容或停用。
3. 想让主 API 更沉浸 / 更自由，可在此加你自己的指令；改动下一次仲裁即生效。

## 影响面
- 模块：`server/narrator-presets.js`、`test/narrator-presets.test.js`、`docs/NARRATOR-PRESETS.md`。
- 接线：`server/context.js`（按 role 分流注入 + few-shot 预填充）、`server/arbiter.js`（传 `enabledPresets()`）、`server/room.js` / `server/hub.js`（持有传递）、`server/app.js`（创建 + 路由）、`public/index.html` / `public/app.js` / `public/style.css`（面板）、`scripts/check-boundaries.mjs`（narrator-presets 入 L0）。

## 验收
- 全量测试通过（含 narrator-presets：出厂无内置 / 自定义增删改 / 启用开关剔除 / 顺序与 role / system 顶部 + few-shot 预填充注入 / 无预设不破坏旧路径）。
- `GET /api/narrator-presets` 默认返回空列表；新增的自定义预设 role 正确、默认启用。
- 预填充对话对以 user/assistant 顺序进入 messages，最终仍接裁决指令与 JSON 输出要求。