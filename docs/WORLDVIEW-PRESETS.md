# 预设世界观角色卡（Worldview Presets）

## 目标
房主无需手动上传世界观卡/等待 LLM 属性生成，**一键应用内置预设**即完成：世界观文本 + 属性维度 + 购点预算，立刻进入建角色阶段，方便快速开房测试（尤其配合 AI 队友）。

## 背景
- 开房到可玩原流程：上传世界观卡 → `generateAttributes` 走 LLM（attributes 角色）生成属性模板 → `worldview.attributes.ready` → 建角色。
- LLM 生成依赖网络/角色配置，失败会降级 default（4 维）。为"直接使用 + 添加 AI 队友测试"，预设提供**固定属性模板**，跳过 LLM、离线可用。

## 设计

### 1. 数据（`server/worldviews.js`，L0）
每个预设 = `{ id, name, desc, card, attributes, attributePoints }`：
- `card`：`chara_card_v2`（`name/scenario/system_prompt/goal`），经 `normalizeWorldview` 标准化。
- `attributes`：固定维度数组 `[{ id, label, min, max, cost:'linear' }]`，满足 `validateAttributeTemplate`（3..8 维、min 1..10、max<=40、cost linear）。
- `attributePoints`：购点预算（10..1000）。

内置预设：
| id | name | 题材 | 维度 | 预算 |
|---|---|---|---|---|
| `prism-tavern` | 棱镜酒馆 · 边境小镇 | 奇幻跑团 | 力量/敏捷/体质/智力/感知/魅力（8..15） | 27 |
| `azure-realm` | 青冥仙域 | 仙侠 | 灵慧/剑心/丹火/真符/神识/体魄（1..20） | 60 |

### 2. 应用（`server/lobby.js` `applyWorldviewPreset`）
- 仅 host，phase 须 `lobby/creating`（同 `setWorldview`）。
- `normalizeWorldview(preset.card)` → 直接填 `attributes/attributePoints`（`source='preset'`）。
- phase → `creating`；下发 `worldview.updated` + `worldview.attributes.ready`（`source='preset'`，前端复用现有 handler，无需改动）。
- 不调用 LLM，即点即用。

### 3. 协议（`server/protocol.js` + `hub.js`）
- WS `worldview.preset`（顶层 `presetId`）→ `hub` 路由 `room.applyWorldviewPreset(ctx.member, message.payload.presetId)`。
- HTTP `GET /api/worldview/presets` → `{ presets: [{id,name,desc}] }`（脱敏）。

### 4. 前端（`public/`）
- 世界观区块加「预设」下拉（`GET /api/worldview/presets` 填充）+「使用预设」按钮（host 且 lobby/creating 显示）。
- 点击发送 `worldview.preset`；属性模板就位后即可建角色。

## 使用（测试路径）
1. 开房（host）→ 世界观卡区选预设（如 棱镜酒馆）→「使用预设」。
2. 属性模板即刻就位（6 维/27 点）→ 建角色（填性格，属性点按需分配）。
3. 顶栏选人格 →「AI 队友」（可加多个不同人格）。
4. 「开始游戏」→ 提交行动，AI 依次跟随。

## 影响面
- 新增：`server/worldviews.js`、`test/worldview-preset.test.js`、`docs/WORLDVIEW-PRESETS.md`。
- 改动：`server/lobby.js`（applyWorldviewPreset）、`server/protocol.js`（worldview.preset）、`server/hub.js`（路由）、`server/app.js`（GET 预设 API）、`public/index.html`、`public/app.js`、`scripts/check-boundaries.mjs`（worldviews 入 L0）。
- `attributes`/`arbiter` 不改（预设属性模板走正常校验）。

## 验收
- 全量测试通过。
- host 应用预设 → 世界观 + 属性模板就位，无需等 LLM。
- 预设属性模板合法（validateAttributeTemplate 通过）。
- 应用预设后能正常建角色 + 加 AI 队友 + 开局。
