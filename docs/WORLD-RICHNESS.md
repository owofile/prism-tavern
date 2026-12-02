# 世界观丰富化与记忆系统（World Richness & Memory）

## 背景与问题
当前预设世界观（`server/worldviews.js`）只有卡文本（scenario/system_prompt/goal）+ 属性维度，
**无世界书、无 NPC 档案、无故事推进钩子**，叙事平庸、缺乏推进与玩欲。具体短板：

1. **世界书**：仅存在于角色卡（`room.worldbookEntries()` 从 cards 聚合），房主无法查看/编辑，
   也无法在房间级共享；`context.js` 只用少量预算（min(400, budget/5)）按关键词激活。
2. **记忆召回缺失**：叙事 AI 只看到当前真值 + 最近 12 条事件 + 少量世界书。遇到"之前见过的 NPC"
   时，AI 无从获得该 NPC 的过往故事，无法形成连续叙事。
3. **总故事上下文无压缩**：事件日志无限增长，长局超预算后被粗暴裁剪（从最旧开始丢），
   前情被静默遗忘。
4. **无人际关系图**：角色间关系（盟友/敌对/恩怨）没有建模，AI 难以依据关系推进互动。

## 目标
1. **世界观丰富化**：预设附带房间级世界书（worldbook）+ NPC 档案（story/memory）+ 故事主线钩子（storyline）。
2. **世界书入房间级 worldview**，房主可查看/编辑（WS `worldbook.get` / `worldbook.set`）。
3. **记忆召回**：检测剧情提及已出场 NPC → 把该 NPC 的 story/memory 注入叙事上下文。
4. **人际关系图**：每实体关系数组 `[{targetId,label,strength,note,updatedBeat}]`，定期（每 N 轮）更新。
5. **故事摘要压缩**：每 M 轮把旧事件压缩进 `state.storySummary`，上下文只带摘要 + 近期事件。

## 数据模型（`server/state.js` `createRoomState`）
```js
{
  roomId, seq, beat, phase,
  worldview: {
    ...card,                    // name/scenario/system_prompt/goal
    attributes, attributePoints,
    worldbook: [ ...entries ],  // 房间级世界书（房主可编辑，随快照持久化）
    storyline: '主线钩子文本',   // 推进线索
  },
  storySummary: { text: '', fromSeq: 0, beat: 0 },   // 总故事摘要（压缩产物）
  relationships: {},            // { [entityId]: [{targetId,label,strength,note,updatedBeat}] }
  memories: {},                 // { [entityId]: [{id,category,text,tags,beat}] }  记忆档案
  rules, regions, entities, knowledge, turn,
}
```
`createEntity` 增加 `story`（一句话简介，供叙事/召回）；NPC 的 `story/memory` 由预设（worldviews.js）写入。

## 模块改动
| 模块 | 改动 |
|---|---|
| `worldviews.js` | 丰富预设：`card.worldbook`（标准条目）+ `npcs`（NPC 档案: 名/区域/story/memory）+ `storyline` |
| `worldview.js` | `normalizeWorldview` 透传 `worldbook/storyline`；`worldviewSummary` 下发 worldbook 摘要 |
| `state.js` | `createRoomState` 加 `storySummary/relationships/memories`；`createEntity` 加 `story` |
| `worldbook.js` | 导出 `selectMemoriesForEntities`（文本提及 → 匹配实体 → 聚合 memory/story，预算裁剪） |
| `room.js` | `worldbookEntries()` 聚合 `state.worldview.worldbook`；`applyWorldviewPreset/setWorldview` 写入 NPC/记忆/主线；新增 `installWorldRichness`（周期摘要压缩 + 关系图更新 + 记忆召回触发） |
| `context.js` | `assembleContext` 注入 `【故事摘要】【人物记忆】【人际关系】` 槽位 |
| `lobby.js` | `setWorldview/applyWorldviewPreset` 落库世界书 + NPC 档案 + 主线；`worldbookGet/worldbookSet`（host） |
| `hub.js` / `protocol.js` | WS `worldbook.get`/`worldbook.set` 路由 + 白名单 |
| 前端 | 房主世界观区显示世界书条目数 + 查看/编辑面板；角色/NPC 详情显示 story + 记忆 |
| 测试 / 文档 | `test/world-richness.test.js`、`docs/WORLD-RICHNESS.md` |

## 记忆召回（核心）
- **触发源**：本 beat 事件 narration + 动作意图 + 同区域可见实体名。
- **匹配**：文本包含 NPC 名/entityId → 命中该实体 → 注入其 `story` + 近期 `memories`（按 tags 命中）。
- **注入槽位**：上下文 `【人物记忆】`，预算 `min(300, budget/8)`，防挤占主槽。

## 关系图 / 摘要（周期任务）
- **关系图**：每 `RELATIONSHIP_EVERY=5` 轮，对当前活跃实体重算关系：
  - 规则式基础版：按共同出现（同区域同 beat 次数）+ 属性差异 + 事件类型（攻击/救助/交谈）增减 strength。
  - 可选升级：LLM 异步生成（后台，不阻塞结算）。
- **摘要压缩**：每 `SUMMARY_EVERY=8` 轮，把最旧 50% 事件写入 `storySummary.text`
  （规则截断保留关键事件；可选 LLM 摘要），事件日志只保留近期，防止无界增长。

## 验收
- 预设带世界书 + NPC 档案 + 主线；应用后房主可见世界书并可编辑（持久化）。
- 提及已出场 NPC → 叙事上下文出现该 NPC 的记忆槽位（测试断言）。
- 关系图每 N 轮更新且进上下文；摘要每 M 轮压缩且上下文带摘要。
- 全量测试通过 + 边界检查通过 + 设备验证。

## 待办（后续）

- 面板与属性的实时刷新观感继续打磨（数据下发已通）。
- 涌现区域可在 GM 面板查看/编辑（当前随世界模板/快照持久化）。
- 长局下世界书条目与地图数量的可读性治理（目前靠涌现限额兜底）。

---

## 世界观驱动的地图与场景一致性（2026-12 增补）

### 问题
早期地图区域、常驻 NPC 都是**硬编码**的棱镜酒馆模板，与世界书/世界观完全脱节：
- `state.js createRoomState` 写死 hall/cellar/alley/vault/square（名"酒馆大厅/酒窖…"）。
- `room.js` 写死"老酒保" NPC + `ensureOpeningScene` 写死酒馆开场文本。
- 世界书生成 prompt 不产地图，生成的 NPC/玩家一律兜底在 hall。
结果：不管世界书是仙侠/赛博/井底，进去都是"酒馆大厅 + 老酒保"，严重割裂。

### 方案：世界书自带地图（regions），安装即替换
1. **worldbook-gen**：prompt 要求模型额外输出
   - `regions: [{ id, name, connectsTo[], desc }]` —— 3~6 个**完全贴合该世界**的连通地点（地名用世界里的真实称呼，禁止通用名）。
   - `startRegion` —— 玩家开场所在。
   `normalizeRegions(raw)` 标准化：id 小写化去非法、connectsTo 过滤+**双向补全**、孤立区挂到 start、startRegion 兜底首个。校验器输出 `regions/startRegion`。
2. **installWorldbookArtifacts（重建语义）**：世界书带 regions 时 →
   - **替换** `state.regions` 为新地图；`state.startRegion` 设定。
   - 清除上一版世界书生成的 NPC（`flags.wb` 标记的），保留玩家/AI 队友；落在已消失区域的实体迁到 startRegion。
   - 世界书 NPC 落位到其 regionId（无则 startRegion），打 `flags.wb`。
   → 换一张世界观卡，地图与 NPC 整套重建，无残留。
3. **去硬编码**：移除"老酒保"常驻 NPC；默认区域仅留**中性占位**（中央/地下/外围/深处/开阔区域，真实地图由世界书覆盖）。
4. **开场场景**：`ensureOpeningScene` 用 startRegion 的 name/desc（或世界总纲首句），不再写死酒馆。
5. **主 API 上下文注入地图**：`context.js mapBrief(state, viewer)` 注入
   `【当前所在】+【可前往】`（恒有），真实地图（有 desc）再加 `【世界区域】`全图枚举；
   使叙事 AI 只用本世界的地名、不凭空造未定义地点。
6. **实体落位**：`createEntity`/`addMember`/AI 队友默认区域改为 `startRegion`（世界书替换后 hall 可能不存在）。
7. **预设补全**：`worldviews.js` 两个预设各自带 `regions` + `startRegion`
   （棱镜酒馆=灰石镇主题；青冥仙域=山门/主峰/禁地/坊市/暗巷，并补齐其世界书/NPC/主线）。

### 前端
- 地图 canvas 依 `snapshot.regions` 动态布局：已知区域用 `MAP_LAYOUT` 坐标，未知(世界书新区域)自动环形排布，名称用世界真实称呼。
- "面板"（角色属性含他人 / 人脉关系网 / 故事摘要）读取快照 `entities.attrs / relationshipGraph / storySummary`，随行动/结算刷新。

### 测试
`test/world-map.test.js`：normalizeRegions 双向/孤立/非法过滤；世界书安装替换酒馆地图 + NPC 落位打标记；换新卡旧 NPC 清除/新地图重建/玩家迁移；assembleContext 注入地图块。全量测试通过。

## 世界涌现（运行时扩展地图/NPC）

玩家探索到地图上尚无的地点、或剧情合理需要新人物登场时，世界会**按需生长**，而不是写死或报错迷路。

### 统一范式（emergence.js，L0）
narrator 在裁决 JSON 里可选输出 `emerge`（与 verdict/narration 平级），声明要新增的世界要素：
```json
"emerge": {
  "regions":  [ { id, name, desc, connectsTo: [已存在的区域id] } ],
  "entities": [ { name, kind: npc|item, regionId, story, secret, memories:[...] } ]
}
```
服务端 `Room.commitEmerge(group)`（mixin）处理，**强校验 + 限额 + 只增不删**：
1. `validateEmerge`：区域 id 规范化/去重；**新区域必须 connectsTo 引用已存在地图**（否则视为"孤岛"拒绝，防玩家迷路/地图碎裂）；实体落在不存在区域则回退起始区；上限 每 beat 区域≤3、实体≤4，全房区域≤24、实体≤48。
2. `applyEmerge`：区域落地并**双向补全连接**；实体走 `createEntity` 打 `flags.emerged`（可 `secret`），带 story + memories；relations 并入关系图。
3. **结合投骰**：若该发现需要检定（`requiresCheck`），`commitEmerge` 只在 `check.success` 为真时采纳，失败则不生成（"没找到/进不去"），完全贴合跑团叙事。
4. 落地后 `pushSnapshots + broadcastPresence`，玩家的**地图与在场角色即时刷新**。

### 安全边界
`emerge` 走**独立通道**，不经 patch —— patch 仍锁死"只能改已存在实体的字段、禁止 /regions"，把模型不可信输出的攻击面隔离在一个小校验函数里。`context.js OUTPUT_SCHEMA` 明确约束：只在地点/人物**符合世界观**时输出 emerge，否则正常 reject/模糊处理。

### 测试
`test/emergence.test.js`（孤岛拒绝/上限/落位/双向连接/检定失败不生成/成功采纳）+ `flow-e2e.test.js` 探索步（地图长出"裂隙深处"+ 守灯人 NPC + 双向连通 + 记忆 + 观测台记录）。全量测试通过。

### 待办（后续）
- 面板与属性的实时刷新联动进一步打磨（用户反馈"面板没接起来"，已修数据下发，UI 刷新观感待复测）。
- 涌现区域可在 GM 面板查看/编辑（当前随世界模板/快照持久化）。
