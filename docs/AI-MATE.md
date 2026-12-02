# AI 队友（AI Mate）人格系统

## 目标
单人玩（无真人队友）时，房间内有一个 **AI 控制的角色**跟随玩家行动，让酒馆流程正常运转。AI 队友有**人格**（激进/平和/谨慎/好奇）、**系统提示词**（含游戏规则、世界观、场景、自身属性、人格倾向），每轮玩家行动结算后**自动跟一次行动**。

## 背景
- 项目是多人分视角酒馆：玩家提交行动 → `sequencer.submit`（beat 窗口合并）→ `resolveBeat`（仲裁）。单机无队友时只有自己，流程单调。
- 用户诉求：AI 队友"每轮大家都行动完成后跟在后面行动"，要有人格、提示词、知道规则。

## 设计：响应型跟随 AI

### 1. 触发模型
AI 队友**不主动抢节奏**，只在玩家行动结算后跟一次：

```
玩家提交行动 → sequencer 合并 → resolveBeat 仲裁结算
                                        │
                              本批含玩家行动？
                                        │是
                                        ▼
                          AI 队友自动生成行动 → submitAction → 下一窗口
```

- 触发点：`room.resolveBeat` 成功结算后，若**本批含非 AI（玩家）行动**且有 AI 队友，则让 AI 队友提交一次行动。
- AI 行动也走同一套 `submitAction → sequencer → resolveBeat`，天然兼容，无需特殊通道。
- 玩家不动 → AI 不主动；AI 行动后玩家可继续补，形成"玩家→AI→玩家"交替。

### 2. 人格预设（`server/ai-mate.js`）
| 人格 | 倾向 | 提示词片段 |
|---|---|---|
| `aggressive` 激进 | 攻击/主动 | 你性情急躁，倾向直接动手、主动出击，少废话 |
| `peaceful` 平和 | 交谈/观察 | 你温和理性，倾向交流、观察，避免无谓冲突 |
| `cautious` 谨慎 | 观察/行动 | 你谨慎多疑，先观察评估，再相机而动 |
| `curious` 好奇 | 观察/说话 | 你好奇心重，爱探索、打探消息、四处张望 |

### 3. 提示词（`buildAIMateContext`）
```
你是「AI队友名」，性格【人格】。
【规则】每轮一个行动：说话/行动/攻击/观察/自定义；目标需同区域；当前轮到你或回合序。
【世界观】...  【场景】你所在区域：X，可见：角色/物品列表...
【你的角色】属性：力量X 敏捷X 体质X 智力X...
【性格】<人格倾向片段>
【在场】其他角色（含玩家）及状态/位置。
输出一个 JSON 行动：{"kind":"observe","targets":[{"entityId":"...","distance":"same_region"}],"intent":"一句话意图"}
```

### 4. 行动生成（`generateAIAction`）
- 用 `narrator` 角色 LLM（`llm.role('narrator')`）生成 JSON 行动。
- 失败/超时 → 降级默认行动（`observe`，intent="观察四周"），保证 AI 不断档。
- 返回 `{ kind, targets, intent }` → `room.submitAction(aiMember, { actionId, actorId, regionId, kind, targets, intent })`。

### 5. 房间集成（`server/room.js`）
- `addAIMate(personality)`：创建实体（`kind='player'`，名如 `AI·激进`）+ 虚拟 member（无 WS，`send:()=>{}`），并入 `turn.order`。支持**多个**不同人格 AI 队友并存（重复同人格拒绝）。
- `this.aiMates = [{ entityId, memberId, personalityId }]`（数组）。
- `resolveBeat` 结算后触发 `this.maybeAIAct(actions)`：本批含玩家行动才行动，**每个 AI 依次跟一次**（按添加顺序）。
- `maybeAIAct`：构造上下文 → `generateAIAction` → `submitAction`；记录 `gm.busy`。
- 跑团判定：AI 行动若 LLM 声明 `requiresCheck`，仲裁自动掷 d20+属性修正 vs DC（`server/dice.js`，可复现 seed）。

### 6. WS 消息（`server/hub.js` + `room.js`）
- `aiMate.add`（host）→ body `{ personality }` → `room.addAIMate`，广播 `presence` + `notice`。可多次添加不同人格。
- `aiMate.remove`（host）→ 移除指定 AI 队友（可选）。

### 7. 前端（`public/`）
- 顶栏/大厅加「AI 队友」按钮（host 可见），弹出人格选择（激进/平和/谨慎/好奇），发送 `aiMate.add`。
- AI 队友作为普通成员显示（`kind='player'`）。

## 影响面
- 新增：`server/ai-mate.js`、`docs/AI-MATE.md`。
- 改动：`server/room.js`（addAIMate/maybeAIAct/resolveBeat 触发）、`server/hub.js`（aiMate.add 路由）、`server/app.js`（无，走 WS）、`public/app.js`/`index.html`/`style.css`（按钮+弹层）。
- `check-boundaries`：`ai-mate` 纳入 L2/L3（依赖 llm+state+logger，被 room 用）。
- `arbiter`/`attributes` **不改**（AI 行动走正常仲裁）。

## 验收
- L1：房间 host 发送 `aiMate.add` → 房间出现 AI 队友实体 + 成员。
- L2：玩家提交行动结算后，AI 队友自动提交一次行动（日志可见 AI 行动 + 仲裁）。
- L3：AI 行动走 `narrator` 模型（`neohorse-1.5-flash-preview`），失败降级默认行动不崩。
- L4：人格影响提示词（激进 vs 平和 prompt 不同）。
- L5：全量测试通过。
