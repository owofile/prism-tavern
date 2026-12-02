# 世界涌现（Runtime Emergence）

运行时让世界**持续生长**的机制：模型在裁决中声明新地点、新人物、人物关系，服务端强校验后落地。玩家探索地图上没有的地方时，世界真的会长出新的区域和 NPC，而不是撞上一堵墙。

## 为什么

早期版本地图由世界书一次生成后固定。玩家想探索"地图上没标注的洞穴"时，只能得到"那里什么都没有"。这违背跑团的核心乐趣。

但模型输出不可信，直接落地会导致三类事故：

1. **孤岛区域** —— 新区域不接任何已有地图，玩家永远走不到。
2. **数量失控** —— 模型每回合都造一堆，地图迅速膨胀到不可读。
3. **注入/伪造** —— 模型编出不符合世界观的东西。

所以涌现走**独立通道**，与 `patch` 完全分开，全程校验、限额、只增不删。

## 协议

裁决 JSON 的 `emerge` 字段（`server/context.js` 的 `OUTPUT_SCHEMA`）：

```json
"emerge": {
  "regions": [ { "id": "小写区id", "name": "贴合世界观的地名", "desc": "1~2句",
                "connectsTo": ["必须引用已存在或本批的区域id"] } ],
  "entities": [ { "name": "NPC/物品名", "kind": "npc | item", "regionId": "存在的区域id",
                  "story": "一句话", "secret": false,
                  "memories": [ { "category": "初见", "text": "记忆片段", "tags": ["关键词"] } ] } ],
  "relations": [ { "a": "人名或NPC名", "b": "人名或NPC名", "label": "师徒", "strength": 1 } ]
}
```

**关键约定：`relations` 的 `a`/`b` 直接写名字**（玩家名或 NPC 名，含本批刚涌现的 NPC）。模型不知道内部实体 id（`e_xxxxx`），写名字才能在服务端解析。

不需要新增就省略 `emerge` 字段。

## 校验（`validateEmerge`，不写 state）

| 规则 | 目的 |
|---|---|
| 新区域 `connectsTo` 必须含至少一个现存/本批区域，否则拒绝 | 防孤岛，玩家不会迷路 |
| 区域 id 小写化、去非法字符、限长 32 | 规范 id |
| 实体落在未知区域时回落到起始区 | 防悬空 |
| 每 beat 上限：区域 3 / 实体 4 / 关系 6 | 防数量失控 |
| 总量上限：区域 24 / 实体 48 | 防长期膨胀 |
| 关系端点为空或相同 → 拒绝并留痕 | 防脏边 |
| 所有拒绝都写进 `notes` | 观测台可排查 |

## 落地（`applyEmerge`）

顺序固定：`regions → entities → relationships`。

- 新区域写入后**双向补连接**，地图连通性自动成立。
- 新实体用 `createEntity` 创建并打 `flags.emerged`，`secret` 可选（房主可见的私藏线索）。
- 实体自带的 `memories` 写入记忆档案，NPC 从诞生就"记得"自己的来历。
- 关系按名字解析成实体 id 后**双向写入人脉图**（与玩家主动建立的关系同一张图）。
- 解析不出端点就静默跳过，不产生脏边。

## 采纳时机（`commitEmerge`）

- 挂载在 `Room.prototype`（mixin，不占用 `room.js` 行数预算）。
- **检定失败不生成**：`requiresCheck` 未通过时，世界不会因失败而扩展——"检定才能发现/抵达"的语义由此成立。
- 无 `emerge` 字段或全部被拒 → 返回 null，不动状态。

## 可见性

涌现落地后广播一条 `world.emerged` 叙事事件，形如：

> 【世界延展】新地点「灯塔下海蚀洞」，新登场「守灯人」，人物关系起了变化。

前端以系统样式呈现。若没有这条提示，玩家和 GM 都无法察觉世界正在生长，这个功能就等于没有。

落地后依次调用 `pushSnapshots()` 与 `broadcastPresence()`，地图与在场列表即时刷新。

## 观测台

每次涌现记录一条 `verdict` 遥测（`purpose: emerge`），含新增区域、实体、关系与校验 `notes`。观测台可查每次世界扩张的确切来源。

## 真模型实测

2026-12-01 真模型 live 跑团（无 mock，443s）：玩家探索"地图上未标注的海蚀洞"，模型声明 `emerge`，地图从 6 区扩到 7 区，长出「灯塔下海蚀洞」+ 新实体，且新区域正确接回已有地图。

## 相关文件

- `server/emergence.js` —— 校验/落地/挂载（L0）
- `server/context.js` —— `OUTPUT_SCHEMA` 与涌现说明
- `server/room.js` —— 结算路径调用 `commitEmerge`
- `test/emergence.test.js` —— 孤岛拒绝、落位、上限、名字解析、检定采纳、叙事事件

## 相关文档

- `docs/WORLD-RICHNESS.md` —— 地图/世界书一致性（涌现是其运行时延续）
- `docs/GM-OBSERVATORY.md` —— 观测台怎么看涌现记录
- `docs/LLM-ROLES.md` —— 模型故障排查