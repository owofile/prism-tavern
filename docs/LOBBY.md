# M8 准备大厅与角色创建（设计）

> 状态：**已实现**（后端核心 + 前端准备大厅 + 真实模型验证，M8-1..M8-6 验收通过）
> 目的：把“角色卡决定世界观/NPC + 玩家捏角色 + 开始/结束判定”落成可实现的方案。
> 依据：SillyTavern 角色卡生态（`chara_card_v2/v3`，PNG tEXt/iTXt、CHARX/ZIP、JSON，均已由 `cards.js` 支持）。

## 0. 一句话

**卡永远单角色，多人靠房间多成员；世界观由房间级世界观卡承载；玩家在准备大厅捏角色，全员就绪才开局。**

## 1. 角色卡的三类分工（核心）

当前 `cards.js` 只把卡当“单角色素材”。要承载“世界观 + NPC”，按用途分三类：

| 卡类型 | 承载内容 | 归属 | 去向 |
|---|---|---|---|
| 玩家角色卡 | 性格 / 外貌 / 属性 / 背景 | 每个玩家一张 | `room.cards[entityId]`，进 `【角色设定】` |
| 世界观卡 | 时代 / 规则 / 阵营 / 总纲 / 目标 | 房间一张（房主上传） | 进全局上下文（新槽位 `【世界观】`） |
| NPC / 世界书卡 | 要人、势力、地点、线索 | 房间共享 | `character_book` 进常驻世界书；NPC 可生成实体 |

要点：
- 玩家卡仍是单角色，**不做“一卡多人”**。
- 世界观卡的 `system_prompt` / `scenario` 进全局上下文（所有玩家共享）。
- 世界观卡的 `character_book` 作为**常驻世界书**（`constant` 恒激活），与玩家卡的 worldbook 并行。
- NPC 实体：由世界书条目按需生成（`createEntity`，kind=npc），挂 `flags.secret` 可做隐藏NPC。

## 2. 双人（多人）游玩

- 房间最多 12 人（现状），每个成员持一张玩家卡。
- 双人 = 2 个玩家成员 + 1 张世界观卡，各自独立角色、独立视角。
- 单人卡无需改造——它只描述“这个玩家扮演谁”。
- 分视角投影（M5 已实现）天然支持“你只能看到你该看到的部分”。

## 3. 准备大厅状态机（新增）

引入房间阶段（`state.phase`）：

```
lobby ──上传世界观卡(自动生成属性模板)──▶ creating ──全员created──▶ ready ──▶ playing ──▶ ended
        ▲                                │                      │           │
        └──────房主重开──────────────────┴──────玩家改角色────────┘           └─目标达成/全灭/房主结束
```

| phase | 含义 | 允许的动作 |
|---|---|---|
| `lobby` | 房主上传世界观卡（触发自动生成专属属性模板）、设规则 | 房主 `worldview.set` / `rules.patch`；玩家等待 |
| `creating` | 玩家捏角色：填性格/外貌、分配属性点 | 玩家 `role.create`（可反复改）；属性模板未生成前 `role.create` 被拒 |
| `ready` | 已提交待校验 | 全员 `created=true` 才进；房主可回退 |
| `playing` | 正式开局 | 现有 `free/turn` 仲裁、行动、移动；仅此阶段允许 `action.submit` / `region.move`（非 playing 拒绝 `phase_locked`） |
| `ended` | 游戏结束 | 只读/复盘；房主 `game.restart` 回 lobby |

**进入 `playing` 的硬校验**（服务端，`room.tryStart`）：
1. 世界观卡已存在；
2. 属性模板已生成（`worldview.attributes` 非空）；
3. 每个在线玩家 `created=true` 且属性合法（点数不超、数值在域内、性格非空）；
4. 规则合法（`damageCap`>0、`beatWindowMs`≥0 等现有校验）。

任一不满足 → `game.start` 拒绝并返回原因，不进入 `playing`。

## 4. 属性维度与属性点（新增）

**属性维度由世界观经 LLM 动态生成**（专属于该世界观），而非写死在卡里：

- 房主上传世界观卡（`worldview.set`）后，服务端**自动**调用 LLM（`attributes.generateAttributeTemplate`）生成专属属性模板：
  - 输入：世界观卡的 `name/scenario/system_prompt/goal` + 卡内可能存在的属性建议/预算参考。
  - 输出（严格 JSON）：`{ attributes: [{id,label,min,max,cost}], attributePoints }`。
- **无 LLM（未配置密钥）或生成失败** → 回退**固定默认模板**（力量/敏捷/体质/智力，27 点），保证可玩。
- 模板生成期间广播 `worldview.attributes.generating`；完成后广播 `worldview.attributes.ready`（含 `source: llm|default`）。
- 玩家在 `creating` 阶段按模板分配点数，超预算/域外/缺失维度均被拒（`bad_attributes`）。

属性模板示例（LLM 生成，可能完全不同）：

```jsonc
{
  "attributes": [
    { "id": "wit", "label": "灵性", "min": 3, "max": 18, "cost": "linear" },
    { "id": "pow", "label": "气力", "min": 3, "max": 18, "cost": "linear" },
    { "id": "mag", "label": "术法", "min": 3, "max": 18, "cost": "linear" }
  ],
  "attributePoints": 27
}
```

- `cost: "linear"`（每点 1 分）或 `"curve"`（D&D 5e 式分段计价，后续扩展）。
- 玩家填值写入 `attrs[wit|pow|...]`，与现有 `attrs.hp/maxHp` 并存。
- 前端渲染“属性点分配器”：当前值 / 剩余点数 / ± 步进，点满或确认才允许提交。
- `requiresCheck`（M4 检定）掷骰时用这些属性作能力修正值。

## 5. 开始 / 结束判定

### 开始
- 房主发 `game.start` → `room.tryStart()` 做 §3 硬校验 → 通过则 `phase='playing'`，广播 `game.started`。
- 不通过则广播 `game.rejected`（含原因），停留在 `ready`。

### 结束
- **房主手动结束**：`game.end` → `phase='ended'`，广播 `game.ended`（含原因）。
- **规则可声明目标**（先做可选）：世界观卡可声明 `goal` 文本，服务端提供“目标达成”钩子（后置，不做自动判定）。
- 全灭：所有在线玩家 `status∈{dead,retired}` 时自动 `ended`（可选，先做房主手动）。

## 6. 需要新增的模块

| 层 | 模块 | 内容 |
|---|---|---|
| L0 | `worldview.js`（新） | 世界观卡标准化（复用 `normalizeCard`）；attributes/attributePoints 初始为空 |
| L0 | `attributes.js`（新） | 属性模板生成器（LLM/降级默认）、点数校验、购点成本、属性修正值（`mod`） |
| L1 | `context.js`（改） | 增加 `【世界观】` 槽位（全局）+ 属性/能力清单 |
| L2 | `arbiter.js`（改） | `requiresCheck` 掷骰用玩家属性（M4 联动） |
| L3 | `lobby.js`（新） | M8 mixin：phase 状态机、属性模板生成、`tryStart/end/restart`、全员 created/ready |
| L3 | `room.js`（改） | 成员 created/ready、快照读写 `phase/worldview`、挂载 lobby mixin |
| L3 | `hub.js`（改） | 新增消息分发：`worldview.set`、`role.create`、`game.start/end/restart` |
| L0 | `protocol.js`（改） | 新消息 schema + 校验 |
| L4 | `app.js` / `index.js` | 无（环境变量不变） |
| 前端 | `public/*` | 准备大厅界面（世界观卡上传、角色创建面板、属性点分配、就绪/开始/结束按钮、phase 渲染） |

## 7. 新协议消息（草案）

```
worldview.set   { card }                     // 房主，覆盖房间世界观卡；服务端自动生成专属属性模板
role.create     { personality, appearance, attributes:{str:12,...} }  // 玩家，可反复
game.start      {}                            // 房主，tryStart 硬校验
game.end        { reason }                    // 房主，手动结束
game.restart    {}                            // 房主，回 lobby
```

服务端回执：`worldview.updated`、`worldview.attributes.generating`（生成中）、`worldview.attributes.ready`（含 `source: llm|default`）、`role.updated`（含校验结果）、`game.started` / `game.rejected`（含原因）、`game.ended`。
广播：`phase.changed`（携带新 phase + 各成员 created/ready 状态）。

## 8. 验收口径

- M8-1：房主上传世界观卡，全局上下文出现 `【世界观】` 且所有玩家共享。✅
- M8-2：属性模板由 LLM 按世界观自动生成（维度贴合题材）；无 LLM 回退默认模板；玩家在 `creating` 分配点数，超预算被拒。✅（真实模型验证：修仙世界→灵海/悟道/丹魄/剑源）
- M8-3：全员 `created` 后 `game.start` 通过并进入 `playing`；缺世界观卡/属性未生成/属性非法则拒绝。✅
- M8-4：`game.end` 进 `ended`，`game.restart` 回 `lobby`。✅
- M8-5：双人房间两个玩家各持一张卡，`playing` 后按各自视角正常仲裁（回归 M2/M5）。✅
- M8-6：角色卡三类（玩家/世界观/NPC）在 `cards.js` 解析层全部可导入。✅

## 9. 明确不做（M8 内）

- 自动胜利条件判定（只做房主手动 + 目标文本展示）。
- 多世界观卡叠加、跨房间世界共享。
- 属性依赖的技能树 / 专长系统。
- 角色外观可视化（只存文本字段）。
