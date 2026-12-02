# 房间管理（Room Management）

## 目标
把"记房间号才能进"升级为"浏览酒馆列表、按故事名选房加入"，并保证房间持久化后房主/玩家退出可凭会话续玩。核心服务于多人跑团：让开局、找局、续局都顺畅。

## 现状
- 房间以 `roomId` 标识，默认 `r_tavern`；入场页手输房间号 + 可选口令。
- 持久化（`server/persistence.js`）：每房间目录含 `events.jsonl`（审计）+ `snapshot.json`（真值 + 成员 + 角色卡）。启动时 `Hub.init()` 预载所有快照到 `restores`，`getRoom()` 首次访问时恢复，成员 `online:false`。
- 会话续玩（前端 `prism.session`：sessionId/roomId/name/token/card；`prism.seq.<roomId>` 记录已读 seq）：`hello` 带 `sessionId`，后端 `addMember` 命中旧 `sessionId` 即恢复席位（含 `host` 角色），并回 `resumed`。
- 房主归属：首个加入者为 `host`，成员离开仅置 `online:false` 不删除，角色/席位保留，重连即恢复。
- 故事名：`state.worldview.name`（世界观卡名），是天然的房间显示名。

## 设计

### 1. 房间聚合（`server/hub.js` `listRooms()`）
合并「内存活动房间」与「持久化但未实例化的房间（restores）」，每项返回**脱敏摘要**：

| 字段 | 含义 | 来源 |
|---|---|---|
| `id` | 房间号 | room.id / restore key |
| `name` | 故事名（房间显示名） | `state.worldview?.name`，空则 `未命名酒馆` |
| `phase` | 阶段 | `state.phase`（lobby/worldbook/creating/ready/playing/ended） |
| `mode` | 模式 | `state.rules.mode` |
| `online` | 在线人数 | 内存 `memberCount`；restores 为 0 |
| `total` | 成员总数（含离线席位） | `members.size` / `snapshot.members.length` |
| `hostOnline` | 房主是否在线 | 成员中 `role==='host' && online` |
| `seq` | 当前事件序号 | `state.seq` |

- 排序：先按「是否进行中/有在线」再按 seq 降序，热局靠前。
- 不含 token、sessionId、角色卡等敏感数据。
- 数量上限 `MAX_ROOMS`（活动）+ 持久化目录数；接口按上述排序返回，前端可截断展示。

### 2. HTTP 接口（`server/app.js`）
- `GET /api/rooms` → `{ rooms: [摘要...] }`。公开只读，供入场页浏览。
- 不暴露口令；私有房间（设了 token）在摘要里以 `locked`（`room.token` 非空）标记，点入仍需口令。

### 3. 前端「酒馆大厅」列表（`public/index.html` + `app.js`）
- 入场页「房间」输入框下方新增房间列表区块：进入页时自动 `loadRooms()`，带「刷新」按钮。
- 每条卡片：故事名（主）、`#房间号`、阶段中文标签、`在线/总数`、锁标记；点击 → 填入 `#join-room`，昵称已填则可直接进入。
- 列表为空时提示"还没有房间，填个房间号开一家吧"。

### 4. 房间显示名 = 故事名
- 顶栏 `#room-id`：当有世界观时显示「故事名 · 房间号」，否则仅房间号；随 `worldview.updated` 更新。
- 列表同样以故事名为主标识，呼应"房间即一场故事"。

### 5. 续玩与房主（沿用现有，文档化）
- 任一成员（含房主）关闭页面/断线，席位与角色保留；凭 `prism.session` 重连自动恢复。
- 房间在服务重启后从快照恢复，列表照常显示，`hostOnline=false` 直到房主回来。
- 本阶段不引入房主强制转让/认领（避免权限模型复杂化）；房主离线时其他人可作为玩家加入旁听/参与已开放内容。若后续需要"无主可接管"，再单列设计。

## 使用
1. 打开首页 → 自动展示酒馆房间列表（故事名、人数、阶段）。
2. 点某个进行中的房间 → 输入昵称/口令 → 进入；或填新房间号自开一桌。
3. 中途退出，重新打开首页 → 列表仍可见 → 凭会话点入即恢复原席位；房主回来仍为房主。

## 影响面
- 改动：`server/hub.js`（listRooms + roomSummary）、`server/app.js`（GET /api/rooms）、`public/index.html`（列表区块）、`public/app.js`（loadRooms/render/点击/顶栏名）、`public/style.css`（列表样式 + 移动端）。
- 新增测试：房间摘要聚合（活动 + 持久化、脱敏、排序、locked）。
- 不改业务状态机与协议消息（纯读接口 + UI）。

## 验收
- `GET /api/rooms` 返回去重后的房间摘要，敏感字段不外泄。
- 服务重启后，未被点开的历史房间也能出现在列表（来自 restores）。
- 前端列表点入可正确加入；顶栏与列表均显示故事名。
- 房主断线重连恢复房主身份；列表 `hostOnline` 如实反映。
- 后端全量测试通过，边界检查通过。
