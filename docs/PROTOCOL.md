# 通信协议

本文是客户端与服务端之间的唯一契约。改消息字段必须同时改 `server/protocol.js`、`public/app.js` 和本文。

## 1. 传输

- HTTP：`GET /` 静态前端；`GET /api/health`；`GET /api/config`；`POST /api/cards/parse`。
- WebSocket：`/ws`，文本帧，JSON 编码，单帧上限 1 MiB。
- 心跳：服务端每 30 秒发 ping 帧，客户端浏览器自动回 pong；业务层 `ping/pong` 是另一回事（测 RTT）。
- 单条消息上限由协议层的字段长度约束，不单独限帧。

## 2. 握手

连接建立后第一条消息必须是 `hello`，10 秒内未握手会被关闭（1008）。

```jsonc
// 客户端 -> 服务端
{
  "type": "hello",
  "roomId": "r_tavern",       // 1..64
  "token": "moon",            // 房间口令，可空
  "sessionId": "s_ab12cd34",  // 8..64，客户端生成并持久化，用于重连找回角色
  "name": "爱丽丝",            // 1..24
  "card": { }                 // 可选，标准化后的角色卡（见 DOMAIN-MODEL 9）
}
```

```jsonc
// 服务端 -> 客户端
{
  "type": "welcome",
  "roomId": "r_tavern",
  "seq": 12,
  "mode": "free",
  "snapshot": { },              // 含 entities/regions/rules/turn，不含 knowledge
  "you": { "entityId": "e_x", "name": "爱丽丝", "role": "host", "sessionId": "s_ab12cd34", "regionId": "hall" },
  "members": [ { "entityId": "e_x", "name": "爱丽丝", "role": "host", "online": true, "status": "alive" } ],
  "turn": { "round": 1, "turnIndex": 0, "actorId": "e_x", "order": ["e_x"] }
}
```

房间内第一个成员自动成为 `host`，后续为 `player`。

## 3. 客户端 -> 服务端

| type | 载荷 | 语义 |
|---|---|---|
| `hello` | 见上 | 首次握手 |
| `resume` | `{ lastSeq }` | 重连续传，`lastSeq=0` 表示从头 |
| `action.submit` | `{ actionId, actorId, regionId, targets, intent, kind }` | 提交动作（含移动，`kind="move"`） |
| `region.move` | `{ toRegionId }` | 移动区域（协议层保留；前端已改为对话动作，不再发送） |
| `state.patch` | `{ op, path, value }` | 仅房主，且只允许 `/rules/*` |
| `ping` | `{ t }` | RTT 探测 |

除上述核心消息外，服务端还接受这些消息（字段校验见 `server/protocol.js`，白名单式，未知类型一律回 `unknown_type`）：

| type | 载荷 | 用途 |
|---|---|---|
| `worldview.set` | `{ card }` | 房主上传/覆盖世界观卡（触发属性模板自动生成） |
| `worldview.preset` | `{ presetId }` | 房主应用内置世界观预设（免 LLM） |
| `worldbook.generate` | `{ text }` | 用一段文字生成世界书（含地图与 NPC） |
| `worldbook.get` / `worldbook.set` | `{ }` / `{ entries, storyline? }` | 读取/编辑房间级世界书（房主） |
| `world.templates` | `{ }` | 列出已存世界模板 |
| `world.save` / `world.apply` / `world.delete` | `{ name }` / `{ templateId }` | 存为模板 / 复用 / 删除 |
| `member.prepare` | `{ }` | 成员就绪（重开局后重新创建角色） |
| `role.create` | `{ personality, appearance, attributes }` | 创建/修改自己的角色 |
| `game.start` / `game.end` / `game.restart` | `{ }` / `{ reason }` / `{ }` | 房主推进阶段 |
| `aiMate.add` | `{ personality }` | 添加 AI 队友（激进/平和/谨慎/好奇） |

`action.submit`：

```jsonc
{
  "actionId": "ac_1",           // 客户端生成，1..64，用于回执对账
  "actorId": "e_alice",         // 必须等于自己的实体 ID
  "regionId": "hall",
  "targets": [ { "entityId": "e_bob", "distance": "same_region" } ],  // 最多 8 个
  "intent": "我在他的水杯里下毒",   // 1..500 字，视为不可信输入
  "kind": "speak"               // speak | use | attack | observe | custom | move
}
```

**移动是动作，不是地图点击**：地图为纯展示，没有可点选的区域按钮。移动用 `kind="move"` 的动作表达，`intent` 里说明想去哪（例如「我走到厨房看看」）。服务端 `resolveMoveTarget` 按区域名/区域 id 在**当前区域的相邻集合**里匹配；匹配不到回 `move_no_target` 并附上「可前往：…」列表。目的地由服务端确定性结算（位置补丁在裁决里注入），叙事 AI 被要求**不要输出** `regionId` 的 patch，`sanitizePatch` 也会丢弃跨区变更，防止 AI 瞬移。结算后的叙事末尾带 `[位置]<目标区域id>` 标记，前端据此刷新地图。

## 4. 服务端 -> 客户端

| type | 载荷 | 语义 |
|---|---|---|
| `welcome` | 见上 | 握手成功 |
| `event` | `{ seq, event }` | 增量事件，按 seq 单调递增 |
| `snapshot` | `{ seq, state, mode, turn }` | 全量重置或状态补丁后的同步 |
| `action.accepted` | `{ actionId, beat, verdict?, reason? }` | 已入队；有 `verdict` 时是裁决回执 |
| `action.rejected` | `{ actionId, reason, code }` | 硬规则/回合/仲裁驳回 |
| `turn.state` | `{ round, turnIndex, actorId, order }` | 回合状态 |
| `gm.busy` | `{ beat, queued }` | 仲裁中与队列长度 |
| `presence` | `{ members }` | 成员上下线 |
| `notice` | `{ level, text }` | `info` / `degraded` |
| `state.rejected` | `{ path, code, reason }` | 房主改规则失败 |
| `error` | `{ code, message }` | 协议/服务器错误 |
| `pong` | `{ t }` | 心跳回执 |

## 5. 序号与续传

- `seq` 由房间 `EventLog` 单调分配，只增不减；房间重启后从 1 重新开始。
- 投递是**玩家级**的：每个成员维护自己的 `cursor`，按实际发送的事件推进。
- 客户端规则：
  1. 收到 `event` 且 `seq <= lastSeq` 直接跳过（重放去重）。
  2. 成功渲染后才把 `seq` 写入 `localStorage`。
  3. `welcome` 里有快照，不推进叙事游标；随后 `resume` 用于补齐历史。
  4. 收到 `snapshot` 时把游标推进到快照 `seq`（缺口重置语义）。
- 服务端规则：
  1. 先注册实时投递，再重放缓冲（否则会丢事件）。
  2. 游标按“实际发送的每一条事件”推进，不跳到最新。
  3. `lastSeq + 1 < oldestSeq` 时下发快照，不尝试重放。

## 6. beat 与回合

- 自由模式：动作进入队列，窗口（`rules.beatWindowMs`）从最后一次提交重新计时；窗口结束合并为一个批次，一次裁决。
- 回合模式：窗口为 0，立即结算；只有当前 `turn.actorId` 可提交，其他人收到 `not_your_turn` 与排队位置。
- 一个 beat 内按区域分组，每组产生一条 `action_resolved` 事件，叙事只投递给该区域。
- 空队列不产生 beat。

## 7. 事件类型

| type | 产生位置 | 说明 |
|---|---|---|
| `scene.opened` | 房间首次加入 | 开场场景，每房间一次 |
| `member_joined` | 成员加入 | 全房间可见 |
| `action_resolved` | 仲裁完成 | 可带 patch 与叙事 |
| `region.move` | 移动（两条） | `phase: depart` / `arrive` |
| `world.emerged` | 世界涌现落地 | 【世界延展】新区域/新人物/关系，带 `audience` |
| `system.note` | 预留 | 测试与运维注入，前端按系统消息渲染 |

上表是**事件**（进入 `EventLog`、带 `seq` 与受众）。此外还有大量**广播消息**（不带 seq、不进叙事流），例如 `worldview.updated`、`worldview.attributes.generating|ready`、`worldbook.generating|ready|updated|failed|entries`、`world.saved`、`world.templates`、`worldview.set`、`role.updated`、`member.prepared`、`phase.changed`、`game.started|rejected|ended`。新增广播消息在 `lobby.js` / `room.js` 内产生，前端按类型分发渲染。

新增事件类型必须同时登记本表、PROTOCOL 的测试用例与前端渲染分支。

## 8. 错误码

| code | 触发 |
|---|---|
| `bad_json` / `bad_message` | 非法 JSON / 缺 type |
| `bad_name` / `bad_action_id` / `bad_actor` / `bad_intent` / `bad_kind` | 字段校验失败 |
| `too_many_targets` / `bad_target` | 目标超限或非法 |
| `bad_seq` / `bad_region` / `bad_path` / `bad_op` | 续传/移动/规则补丁字段非法 |
| `unknown_type` | 未知消息类型 |
| `hello_required` / `already_joined` / `hello_timeout` | 握手时序错误 |
| `bad_room_token` / `too_many_rooms` / `room_full` | 准入失败 |
| `rate_limited` | 触发消息限流 |
| `actor_mismatch` | 冒用他人角色 |
| `unknown_actor` / `unknown_target` | 实体不存在 |
| `actor_dead` / `actor_incapacitated` / `actor_captured` / `actor_mind_controlled` / `actor_retired` | 状态不允许 |
| `out_of_range` / `cross_region_denied` / `pvp_disabled` | 作用范围或房间规则 |
| `not_your_turn` | 回合模式插队 |
| `not_connected` / `unknown_region` | 移动路径非法 |
| `host_only` | 非房主改规则 |
| `arbiter_rejected` | 软规则拒绝 |
| `patch_failed` / `server_error` | 兜底 |

## 9. HTTP 接口

### `GET /api/health`

```json
{
  "ok": true,
  "uptime": 120,
  "llm": { "available": true, "model": "neohorse-1.5-flash-preview" },
  "rooms": [ { "id": "r_tavern", "online": 2, "seq": 12, "beat": 3, "mode": "free" } ],
  "clients": 2
}
```

### `GET /api/config`

```json
{ "llmAvailable": true, "beatWindowMs": 1200, "defaultRoomId": "r_tavern" }
```

### `POST /api/cards/parse`

请求（二选一）：

```jsonc
{ "filename": "alice.png", "dataBase64": "iVBORw0..." }
{ "json": { "spec": "chara_card_v2", "data": { } } }
```

响应：`DOMAIN-MODEL 9` 的标准化角色卡。失败返回 `400 { "error": "card_parse_failed", "message": "..." }`，请求体上限 4 MiB。

## 10. 限流

每个连接一个令牌桶（容量默认 30，补速 10/s，可用 `RATE_LIMIT_CAPACITY` / `RATE_LIMIT_REFILL` 调整）。超出后回 `error { code: "rate_limited" }`，消息丢弃；一分钟内累计 10 次超限则关闭连接。

## 11. 兼容性

- 协议无版本号字段；破坏性变更必须升 `package.json` 次版本并在本文标注日期。
- 前端向后兼容策略：未知消息类型忽略，未知事件类型按系统消息渲染。
