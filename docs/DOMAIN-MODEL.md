# 领域模型与真值结构

对应设计文档 DOC-02、DOC-06、DOC-08。所有字段名以本文为准，改字段先改这里。

## 1. 三层分离

| 层 | 存放 | 可变性 | 谁能读 |
|---|---|---|---|
| 真值 state | 房间内存 | 只能通过补丁改 | 服务端；投影后下发 |
| 事件 event | `EventLog` | 只追加 | 按可见性过滤后下发 |
| 叙事 narration | 事件字段 | 生成后不可改 | 同上 |

前端没有任何“我是否存活”的权威字段，一切来自快照。角色卡的 `system_prompt`，只进上下文，不进判定。

## 2. 房间状态

```jsonc
{
  "roomId": "r_tavern",
  "seq": 12,
  "beat": 3,
  "rules": {
    "mode": "free",              // free | turn
    "allowPvp": false,
    "allowCrossRegion": false,
    "damageCap": 30,
    "beatWindowMs": 1200,        // 100..30000
    "requireCheck": true,
    "maxActionsPerBeat": 6
  },
  "regions": {
    "hall":   { "id": "hall",   "name": "酒馆大厅", "connectsTo": ["cellar", "alley"] },
    "cellar": { "id": "cellar", "name": "酒窖",     "connectsTo": ["hall", "vault"] },
    "alley":  { "id": "alley",  "name": "后巷",     "connectsTo": ["hall", "vault"] },
    "vault":  { "id": "vault",  "name": "地下密室", "connectsTo": ["cellar", "alley"] }
  },
  "entities": { "e_xxxx": { /* 见 2.1 */ } },
  "knowledge": { "e_xxxx": { /* 见 4 */ } },
  "turn": { "order": ["e_a", "e_b"], "index": 0, "round": 1 }
}
```

### 2.1 实体

```jsonc
{
  "id": "e_a1b2c3d4",
  "kind": "player",              // player | npc | item
  "name": "爱丽丝",              // 1..24 字
  "regionId": "hall",
  "status": "alive",
  "attrs": { "hp": 22, "maxHp": 30 },
  "inventory": ["i_rope"],
  "flags": { "secret": false, "poisoned": false }
}
```

`attrs` 只接受有限数值；`hp` 必须落在 `[0, maxHp]`。`flags` 允许任意可 JSON 化的值。

## 3. 状态机

```
alive ──伤害归零──▶ incapacitated ──救援/恢复──▶ alive
  │                     │
  │                     └──持续恶化──▶ dead
  ├──被俘──▶ captured ──解救──▶ alive
  ├──精神控制──▶ mind_controlled ──解除──▶ alive
  └──主动退出──▶ retired（保留席位）
```

| 状态 | 可提交动作 | 可移动 | 可被救援 | 说明 |
|---|---|---|---|---|
| `alive` | 全部 | 是 | — | 正常 |
| `incapacitated` | `speak` / `observe` | 否 | 是 | 血量归零自动进入 |
| `dead` | 无（观战） | 否 | 否 | 保留实体 |
| `captured` | `speak` / `observe` | 否 | 是 | 房间规则限定 |
| `mind_controlled` | 无（GM 代写） | 否 | 是 | — |
| `retired` | 无 | 否 | — | 掉线/退出预留 |

硬规则表：`server/arbiter.js` 的 `STATUS_ACTION_GATE`。改状态语义必须同时改表、本文和测试。

## 4. 知识状态

```jsonc
"knowledge": {
  "e_alice": {
    "knownEventIds": ["ev_3", "ev_4"],     // 上限 500，先进先出
    "knownSecrets": ["e_secret_npc", "s_ritual"],
    "beliefs": { "e_bob": "incapacitated" } // 可与真值不一致
  }
}
```

- 只存在于服务端，永不下发（ARCHITECTURE 不变量 4）。
- `knownSecrets` 里放实体 ID 或秘密 ID；秘密实体是否可见由它判定。
- `beliefs` 由投递时观察到的状态补丁更新，支撑“情报有误”玩法。

## 5. 事件

```jsonc
{
  "seq": 12,
  "id": "ev_12",
  "ts": 1764520000123,
  "beat": 3,
  "type": "action_resolved",     // 见 PROTOCOL.md 事件类型表
  "actorId": "e_alice",
  "regionId": "hall",
  "audience": { "kind": "region", "regionId": "hall" },
  "visibility": { "exclude": [], "revealAt": null },
  "patch": [
    { "op": "set", "path": "/entities/e_bob/status", "value": "incapacitated" }
  ],
  "narration": { "text": "毒药发作，比尔的身子软了下去。" },
  "cause": { "beat": 3, "actionIds": ["ac_1"], "mode": "rules-only", "verdict": "allow" }
}
```

- `seq` 房间级单调递增，只由 `EventLog.append` 分配。
- `patch` 是状态变更唯一表达；由 `applyPatch` 执行后事件才入日志。
- `cause` 记录裁决来源，前端据此显示“规则裁决”。

## 6. 补丁与白名单

支持三种 op：`set`、`add`、`remove`。

| 路径 | set | add | remove |
|---|---|---|---|
| `/entities/<id>/name` | 字符串 1..24 | — | — |
| `/entities/<id>/regionId` | 已存在区域 | — | — |
| `/entities/<id>/status` | 六态之一 | — | — |
| `/entities/<id>/attrs/<key>` | 有限数值 | 数值增量 | 删除字段 |
| `/entities/<id>/inventory` | 字符串数组 | 追加去重 | 按值移除 |
| `/entities/<id>/flags/<key>` | 任意 JSON | 数值增量 | 删除字段 |
| `/rules/<field>` | 见规则校验 | — | — |

模型输出额外限制：路径根必须是 `entities`（`arbiter.validateVerdict`）。

## 6b. 检定执行

模型可声明 `requiresCheck: { dc, ability, reason? }`，服务端执行并写入 `cause.check`：

- 掷 `d20 + 修正` vs `dc`，修正 = `abilityModifier(attrs[ability])`（`floor((值-10)/2)`，属性缺失按 10 计）。
- 种子派生自 `actionId`（FNV-1a + mulberry32），同一动作必得同一结果，可复现（DOC-04）。
- `cause.check = { ability, dc, roll, mod, total, success, seed, seedKey }`。
- `dc` 合法域 1..40；非法 `requiresCheck` 导致该裁决输出被拒绝并重试。

## 7. 可见性

五种受众（`perception.isVisible`）：

| kind | 可见对象 |
|---|---|
| `public` | 全体在线成员 |
| `region` | 与 `regionId` 同区域的实体 |
| `entities` | `entityIds` 中的实体 |
| `gm` | 房主（role=host） |
| `secret` | `entityIds` 中的实体 |

`visibility.exclude` 优先级最高，用于“在场但背对”的情形。

**模型声明的受众（DOC-06 6.3）**：模型输出的 `audience` 只允许 `public` / `region` / `entities` 三种（`gm`、`secret` 由服务端生成，不由模型声明）。`entities` 时 `entityIds` 必须非空、全部存在、且只能是本 beat 的动作参与者——不能把私密叙事发给无关者。`region` 的 `regionId` 缺失或未知时回退到发起者所在区域（模型抄 schema 示例不应崩仲裁）。缺省受众为 `{ kind: 'region', regionId: 发起者区域 }`。

**泄漏白名单按受众计算**：公共/区域叙事用区域实体名集合；`entities` 私密叙事用受众的知识交集（`knowledgeIntersection`），确保叙事文本里不出现任何一个受众未知的名字。

## 8. 视角投影

`perception.projectStateForViewer(state, viewer)`：

1. `flags.secret === true` 的实体，仅对自己、房主、`knownSecrets` 包含其 ID 的玩家可见。
2. 非知情者的投影里删除 `flags.secret` 字段，避免反推。
3. `knowledge` 不进入投影。
4. 其余字段按现状下发（骨架阶段不做数值模糊化）。

**上下文中的知识注入**：`context.assembleContext` 增加 `【你已知的秘密】` 槽位，只注入 `knownSecrets` 命中的实体名（含所在区域名），未知内容不暴露。上下文里的 `当前真值`（`stateBrief`）同样套用上述秘密实体过滤规则，与快照投影一致。

## 9. 角色卡模型

`cards.js` 的标准化输出（解析后即丢弃原始二进制）：

```jsonc
{
  "spec": "v2",                       // v1 | v2 | v3
  "name": "爱丽丝",
  "description": "...",
  "personality": "...",
  "scenario": "...",
  "firstMes": "...",
  "alternateGreetings": ["..."],
  "groupOnlyGreetings": ["..."],
  "systemPrompt": "...",
  "postHistoryInstructions": "...",
  "tags": ["fantasy"],
  "creator": "...",
  "version": "1.0",
  "worldbook": [ /* 见 9.1 */ ]
}
```

### 9.1 世界书条目

```jsonc
{
  "id": "wb_1",
  "keys": ["酒保", "吧台"],
  "secondaryKeys": [],
  "content": "...",
  "enabled": true,
  "constant": false,
  "selective": true,
  "caseSensitive": false,
  "insertionOrder": 100,
  "priority": 10,
  "position": "before_char"
}
```

激活规则（`worldbook.selectActiveEntries`）：

1. `enabled === false` 跳过。
2. `constant === true` 恒激活。
3. 其余按主键匹配最近叙事文本（大小写规则见 `caseSensitive`）。
4. 有 `secondaryKeys` 时必须至少命中一个（AND 语义）。
5. 按 `priority` 降序、`insertionOrder` 升序排序，超出 token 预算截断。

角色卡与世界书不进入状态机：它们只作为上下文槽位素材（`context.js`）。

### 9.2 世界观卡与属性模板（M8）

世界观卡是**房间级**（一张，房主上传），承载时代/规则/阵营/总纲/目标，所有玩家共享，进全局上下文 `【世界观】` 槽位。它与角色卡一样只作素材，不写状态机。

属性维度**不由卡硬声明**，而是服务端在 `worldview.set` 后**自动调用 LLM 按世界观生成**专属模板（贴合题材），并存于 `state.worldview`：

```jsonc
// state.worldview（标准化世界观卡 + 生成后的属性模板）
{
  "name": "雾隐世界",
  "scenario": "一个雾气弥漫的城邦。",
  "systemPrompt": "你是一位说书人。",
  "goal": "找出雾源",
  "attributes": [              // 生成后填充；生成前为 null
    { "id": "wit", "label": "灵性", "min": 3, "max": 18, "cost": "linear" },
    { "id": "pow", "label": "气力", "min": 3, "max": 18, "cost": "linear" }
  ],
  "attributePoints": 27        // 生成后填充；生成前为 null
}
```

- 模板生成输入：世界观卡 `name/scenario/system_prompt/goal` + 卡内可能的属性建议/预算参考。
- 模板输出契约（严格 JSON）：`{ attributes:[{id,label,min,max,cost}], attributePoints }`；维度 3..8，`id` 字母/数字/下划线 1..24，`min` 1..10，`max` ≤40，`cost` 仅 `linear`，`attributePoints` 10..1000。
- **无 LLM（未配置密钥）或生成失败** → 回退固定默认模板（力量/敏捷/体质/智力，27 点），`source:'default'`；成功 `source:'llm'`。
- 玩家在 `creating` 阶段分配属性点写入 `entity.attrs[id]`（与 `hp/maxHp` 并存），超预算/域外/缺失维度拒绝。
- `requiresCheck`（M4）检定用 `attrs[ability]` 作修正值，缺失按 10 计。

### 9.3 房间阶段（phase）

`state.phase`：`lobby → creating → ready → playing → ended →（restart）lobby`。

- `creating` 由 `worldview.set` 进入（同时自动生成属性模板）。
- 全员在线玩家 `created=true` → `ready`（隐含就绪，无独立 ready 按钮）。
- `tryStart` 硬校验（世界观卡在、属性模板已生成、全员创建且属性合法、规则合法）→ `playing`。
- `ended` 由房主 `game.end` 进入；`game.restart` 回 `lobby`（保留实体与世界观，清 `created/ready`）。
- 仅 `playing` 阶段允许 `action.submit` / `region.move`（其他阶段拒绝 `phase_locked`）。

## 10. 持久化与恢复

服务端对每个房间做两件事（`server/persistence.js`，L0）：

1. **审计 JSONL**：`appendEvent` 把每个事件追加为一行 JSON 到 `<DATA_DIR>/<房间>/events.jsonl`，按大小轮转保留最近 `rotation` 份。只作审计，不参与恢复。
2. **原子快照**：`writeSnapshot` 写 `snapshot.json`（tmp + rename），内容为完整权威真值（含 `knowledge`，仅服务端）+ 成员 + 角色卡。

**恢复以快照为准**，原因：成员/实体由 `createEntity` 直接写状态（无 patch），重放事件补丁无法重建它们。因此：

- 成员加入/离开与定时器（`SNAPSHOT_INTERVAL_MS`）触发快照；事件变更标记脏，定时器落盘。
- `restoreFrom` 替换真值、重建成员（离线、等重连）、重建角色卡与日志缓冲（缓冲从审计 JSONL 读回最近若干条，支持续传）。
- 快照写串行化（`snapshotWrite` 链）且先等未落盘审计，避免并发覆盖与“丢最后事件”。
- 关闭时 `room.stop()` 做最后一次落盘。

数据目录：默认项目根 `data/`，`DATA_DIR` 覆盖；已加入 `.gitignore`。
