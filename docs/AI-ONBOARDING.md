# 给下一位 AI 的上手说明

你接手的是“棱镜酒馆 Prism Tavern”，零依赖 Node 项目。按顺序读完这五份文档即可开工：

1. `README.md` —— 项目是什么、怎么跑。
2. `docs/ARCHITECTURE.md` —— 分层、依赖方向、数据流、不变量。
3. `docs/DOMAIN-MODEL.md` —— 字段、状态机、补丁白名单。
4. `docs/PROTOCOL.md` —— 消息与 seq 语义。
5. `docs/MODULES.md` —— 每个文件能做什么、不能做什么。

时间有限就只读 ARCHITECTURE 的“不变量”和 MODULES 的“不负责”两节，它们定义了边界。

## 硬规则（违反即打回）

1. **不引入依赖**。`package.json` 保持零 `dependencies`。新增能力优先用 Node 内置。确需依赖，先问用户，再更新本文与边界脚本。
2. **不加构建步骤**。`public/` 是零构建前端，不要引入打包器、不要出现 `import`。
3. **补丁是唯一写状态的入口**。任何 `state.entities[...] = ...` 形式的直接赋值都是 bug，走 `applyPatch`。
4. **seq 只由 `EventLog` 分配**。禁止手动 `state.seq += 1`。
5. **模型输出永远是建议**。新增模型字段时必须过 `validateVerdict`；新增可写路径时必须同时改白名单、DOMAIN-MODEL 和测试。
6. **knowledge 不出服务端**。投影函数只能返回可见结果。
7. **降级要可见**。新增降级分支必须让前端能看出“这不是模型写的”。
8. **文档与代码同改**。改协议改 `PROTOCOL.md`，改字段改 `DOMAIN-MODEL.md`，改模块改 `MODULES.md`。

## 环境坑（Windows 中文）

- PowerShell 5.1 默认 GBK。读中文文件用编辑器工具，不要 `Get-Content`；脚本注释写英文。
- 测试命令必须带引号：`node --test "test/*.test.js"`，否则 Node 会把目录当模块。
- Git 已在 `.gitattributes` 统一 LF，不要改成 CRLF。

## 心智模型

一句话：**服务端是唯一的裁判，事件是唯一的账本，补丁是唯一的笔。**

- 玩家提交的是“意图”，不是结果。
- 移动也是一种意图：`kind="move"` 的动作 + 一句自然语言目的地，服务端只在相邻区域里解析；地图不可点击。
- 硬规则先挡，模型只裁决“是否合理”，代码再校验模型。
- 状态变化必须留下事件，事件必须带受众。
- 前端只做三件事：发意图、按通道渲染、把游标存下来。
- 一切信息（剧情、状态标记、位置标记）都从**同一条叙事文本**里来，前端靠正则截取，不靠额外协议字段。

> 文档里的 `DOC-02` / `DOC-06` 等编号是本项目早期设计文档的编号，只用于对照历史决策；仓库内不存在该目录，以 `docs/` 与代码为准。

## 常见任务落点

| 任务 | 改哪里 | 必须同时改 |
|---|---|---|
| 加动作类型 | `protocol.ACTIONS`、`arbiter.STATUS_ACTION_GATE`、前端下拉 | PROTOCOL、测试 |
| 加房间规则 | `state.RULE_FIELDS`、`writeSet`、房主设置 UI | DOMAIN-MODEL、测试 |
| 加事件类型 | `room` 内显式 `appendEvent`、前端渲染分支 | PROTOCOL 事件表 |
| 加受众类型 | `perception.isVisible` | PROTOCOL、DOC 术语 |
| 换模型供应商 | `llm.js` / `LLM_PRESETS`（预设表） | README「配置模型」、`docs/LLM-CONFIG.md` |
| 加角色卡格式 | `cards.js` 分支 + fixtures | DOMAIN-MODEL、TESTING |
| 加地图能力 | `state.regions` + 前端 canvas/面板 | DOMAIN-MODEL |

## 改动前自检

- [ ] 这个逻辑属于哪一层？依赖方向是否合法（`npm run check`）？
- [ ] 状态写入是否经过 `applyPatch`？
- [ ] 新事件是否声明了 `audience`？
- [ ] 模型不可用时，这条路径还能走吗？降级可见吗？
- [ ] 前端是否只用了 `textContent` 渲染玩家输入？
- [ ] 文档、测试、边界脚本是否同步？

## 提交信息约定

```
feat(module): 一句话
fix(module): 一句话
docs: 一句话
test: 一句话
```

`module` 用文件名去掉扩展名，例如 `feat(cards): 支持 CHARX`。

## 不要做的事

- 不要为了“以后可能用到”加抽象层或事件总线。
- 不要把角色卡/世界书塞进 `state`。
- 不要让 `arbiter` 直接调用 `room` 的方法写状态。
- 不要在 `public/app.js` 里做业务判定（谁是敌人、谁该受伤）。
- 不要用 `innerHTML` 拼接叙事文本。
- 不要为了通过测试放宽不变量。
