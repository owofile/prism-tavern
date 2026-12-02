# 信息面板（角色属性 / 人脉关系网 / 故事摘要）

## 目标
跑团进行中，玩家能在想看时查看：**所有在场角色的属性（含他人）**、**角色间的关系网**、**故事摘要**。手机端屏幕小、模块多，集中收进一个「面板」模态的标签页，叙事主区不被挤占。

## 入口与布局
- 顶栏新增「面板」按钮 `#info-open` → 打开 `#info-modal`（宽模态，移动端为贴底抽屉、内部滚动）。
- 模态内三个 Tab：`角色属性` / `人脉` / `故事`，各自 `#info-roles|#info-relations|#info-story`。
- 桌面三栏保持不变；信息面板是叠加在任意阶段之上的查看入口（playing 期数据最全）。

## 数据下发（`server/perception.js` `projectStateForViewer`）
快照投影新增（仅服务端→该 viewer，不越权）：
- `entities`：本就含每个**可见**实体的 `attrs`（属性），故"他人属性"无需额外协议——已随快照下发，缺的只是前端 UI。
- `relationships`：`state.relationships[viewer.entityId]`（viewer 自己的关系列表）。
- `relationshipGraph`：`{ nodes:[entityId...], edges:[{a,b,label,strength}] }`，**节点=可见实体、边=两端都可见的关系**（按 `a<b` key 去重）。秘密/未见过的实体不在 `entities`，故也不进图 → 人脉图天然不泄露信息差。
- `storySummary`：全局故事摘要 `{text,...}`（长局压缩产物）。

## 关系"无关联不相连"（`server/room.js` `recomputeRelationships`）
- 关系按"同区域同 beat 共同出现"累计强度。
- 修正：`co === 0`（从未同场）**不再建立关系边**，避免给所有实体两两连成"一面之缘"。人脉图里没关系的两点自然不相连。

## 人脉关系网 = 力导向图（记忆海风格）（`public/app.js` `createInfoGraph`）
- 自实现轻量力导向（斥力 + 边弹簧 + 中心引力 + 微噪声漂浮），`requestAnimationFrame` 驱动；强度越高边越"想拉近"、`strength>=3` 的边高亮。
- 渲染为 SVG：`<g>` viewport 统一 `translate(tx,ty) scale(s)`；节点按 kind 着色（你=accent 发光，玩家=private，NPC=muted），连线标注关系名。
- 交互：
  - 滚轮 / 「放大」「缩小」按钮：以指针/画布中心缩放（0.35–4x）。
  - 双指捏合（pointer 事件合并两点距离）：移动端缩放。
  - 拖空白：平移画布；拖节点：固定其位置、松手继续漂浮。
  - 「适应」自动缩放居中到全部节点包围盒；「复位」还原。
  - `touch-action:none` 保证移动端手势给图，`dispose()` 在关闭/切 Tab 时 `cancelAnimationFrame` 防泄漏。
- 背景辉光（`--canvas` + accent-soft 径向），节点 `drop-shadow` 发光，营造"记忆海"观感。

## 角色属性 Tab（`renderInfoRoles`）
- 列出可见实体：名称（自己标「（你）」）、类型、HP、各维度属性（标签取 `worldview.attributes`，回退维度 id）、状态色（濒死/死亡高亮）。
- 满足"想看别人属性"——数据来自快照 `entities.attrs`。

## 故事 Tab（`renderInfoStory`）
- 显示 `storySummary.text`（每 8 轮压缩沉淀）；为空时提示"故事才刚刚开始"。

## 顶栏 = 故事名（房间即一场故事）
- `renderWorldview`：有世界观名时，顶栏 `#room-id` 显示「故事名 · 房间号」；大厅列表同样以故事名为主标识。

## 影响面
- 后端：`perception.js`（relationshipGraph/relationships/storySummary 下发）、`room.js`（recomputeRelationships 未同场不建边）。
- 前端：`index.html`（面板按钮 + 三 Tab 模态）、`app.js`（面板逻辑 + `createInfoGraph` 力导向 + `renderInfoRoles/Story` + 顶栏故事名 + dispose 生命周期）、`style.css`（模态 Tab / 角色卡 / 关系网记忆海样式 + 移动端）。
- 测试：`test/info-data.test.js`（关系 co 过滤、graph 去重/摘要、秘密实体不入图）。

## 验收
- 全量测试通过、边界检查通过。
- playing 中打开「面板」：角色属性含他人、人脉为可缩放/拖拽的关系网（未同场不连线、秘密不出现）、故事显示摘要。
- 手机：面板贴底可滚、关系网双指缩放、按钮可点。
- 关闭/切 Tab 停止动画循环，不泄漏 rAF。
