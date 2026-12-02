# LLM 多角色分工（Different Key for Different Job）

## 目标
项目有多个可用 LLM key（实测：tokenrhythm 免费模型、sensenova 商汤日日新、bailucode 白鹿私有化、xingchen 讯飞星火）。让**不同的 key 负责不同的工作**，按用途（role）独立配置、独立激活，互不干扰。

> 模型选择：项目**不绑定、不内置推荐任何模型或服务商**。任何 OpenAI 兼容的 `chat/completions` 接口都能接，具体用哪家、免费还是付费，由使用者按自己的偏好决定。本文提到的网关与模型只是开发期实测过的例子，不构成推荐或要求。

## 背景
- 现状：`llm-manager` 只有**单套**配置（一个 baseUrl/key/model 给所有用途），`arbiter`（仲裁/叙事）与 `attributes`（属性生成）共用同一个 client。
- 问题：无法让"编写故事"和"其他"用不同 key；换一个用途的模型会影响另一个。
- 用户诉求：有人编故事（仲裁/叙事），有人负责其他（属性生成）。不同 key 各司其职。

## 项目 LLM 工作（调用点）
| 工作（role） | 调用点 | 用途 |
|---|---|---|
| `narrator` | `arbiter.js:259`（经 `room.js:500` 注入） | **仲裁/叙事**：裁决行动、产出叙事视角（verdict/audience/patch） |
| `attributes` | `attributes.js:126`（经 `lobby.js:85` 注入） | **属性模板生成**：按世界观生成角色属性维度 |

## 方案：角色化 manager

### 1. `server/llm-manager.js` 重构为多角色
- 内部持有 `roles = { narrator: Client, attributes: Client }`，每个角色一个 `createLlmClient`。
- `role(name)` 返回对应 client；未配置的角色返回空 client（`enabled=false`，调用抛 `llm-not-configured` 走现有降级）。
- **兼容顶层接口**（hub/room 无感）：`enabled`/`model`/`chatJson` 代理到 `narrator`（默认角色），health 仍显示 narrator。
- `get()` 返回所有角色的脱敏配置 + 角色清单。
- `set({role, baseUrl, apiKey, model, responseFormat})` 更新指定角色并**持久化**。

### 2. 持久化结构（`data/llm-config.json`）
```json
{
  "roles": {
    "narrator":   { "baseUrl": "...", "apiKey": "...", "model": "bailu-auto", "responseFormat": null },
    "attributes": { "baseUrl": "...", "apiKey": "...", "model": "spark-x2.6", "responseFormat": null }
  }
}
```
旧格式（单层 baseUrl/apiKey/model）自动迁移为 `narrator` 角色（向后兼容）。

### 3. 内置预设（与角色无关，共用）

权威来源是 `server/llm-manager.js` 的 `LLM_PRESETS`；**所有预设的 `apiKey` 一律留空**，key 由使用者在界面「API 设置」或 `.env` 里填，不入库。

| 预设 id | baseURL | 模型 | 说明 |
|---|---|---|---|
| `xingchen` | `...xf-yun.com/v2` | `spark-x2.6` | 短调用可用；属性模板这类长 prompt 容易超时 |
| `bailucode` | `bailucode.com/openapi` | `bailu-auto` | 私有化部署，需自备访问方式 |
| `sensenova` | `token.sensenova.cn/v1` | `sensenova-6.8-flash-lite` | 短调用很快 |
| `tokenrhythm-neohorse` | `tokenrhythm.studio/v1` | `neohorse-1.5-flash-preview` | **默认 narrator**：带推理链，叙事最好；单回合 3~45s，偶发 `fetch failed` 与 50s 以上超时 |
| `tokenrhythm-egg` | `tokenrhythm.studio/v1` | `egg-alpha-003` | **已于 2026-12 被服务商下线**（`MODEL_NOT_AVAILABLE`），不要再填 |
| `tokenrhythm-jev4b` | `tokenrhythm.studio/v1` | `NeoHorse-Jev-4B` | 决策模型，走 `/v1/decision` 特殊端点，需另配 |

### 4. 管理 API
- `GET /api/llm` → `{ roles: { narrator: {...脱敏}, attributes: {...脱敏} }, roleList }`
- `PUT /api/llm` → body `{ role, baseUrl, apiKey, model, responseFormat }` 更新指定角色
- `POST /api/llm/test` → body `{ role?, baseUrl, apiKey, model, responseFormat }` 测试指定配置
- `GET /api/llm/roles` → `{ roles: [{id,label,desc}] }`
- `GET /api/llm/presets` → 预设（不变）

### 5. 后端调用链改造
- `room.js:500`：`llm: this.llm.role ? this.llm.role('narrator') : this.llm`（仲裁拿 narrator）
- `lobby.js:85`：`chatJson: (this.llm?.role ? this.llm.role('attributes') : this.llm)?.chatJson`（属性拿 attributes）
- `hub.js` 不变（传 manager 给 room）。

### 6. 前端管理页
- 面板加**角色切换**（叙事 / 属性生成），每个角色独立：预设填充 + key + baseURL + model + 测试 + 保存。
- 保存指定角色后即时生效（`manager.set` 热更新，无需重启）。
- 状态区显示各角色 enabled/model。

## 影响面
- 改：`server/llm-manager.js`（多角色）、`server/app.js`（路由带 role）、`server/room.js`、`server/lobby.js`、`public/app.js`、`public/index.html`、`public/style.css`。
- 新增：`test/llm-roles.test.js`、`docs/LLM-ROLES.md`。
- `hub.js`/`arbiter.js`/`attributes.js` **不改**（角色经注入，逻辑无感）。

## 验收
- L1：`GET /api/llm` 返回两个角色的脱敏配置；`PUT /api/llm {role:'attributes',...}` 只改 attributes，narrator 不受影响。
- L2：仲裁走 narrator 的 model；属性生成走 attributes 的 model（各自独立 client）。
- L3：`POST /api/llm/test` 对白鹿返回 ok:true。
- L4：持久化按角色存储；重启后各角色恢复。
- L5：旧单层配置自动迁移为 narrator，不丢。
- 全量测试通过。

## 分工示例（开发期实测，非推荐）

项目默认不激活任何模型（未配置时走规则降级），下面只是开发期实测过的分工样例，换成什么模型/网关完全由使用者定：

- `narrator`（编故事）：带推理链的模型叙事质感更好；单回合可能 3~45s，偶发 `fetch failed` 与 >50s 超时
- `attributes`（属性/世界书生成）：小任务，短响应模型即可（约 1~2s；整本世界书约 10~12s）
- 经验：链路不稳时，narrator 选到该网关更稳的那一侧

## 模型故障排查（真机踩过的坑）

| 报错码 | 含义 | 处理 |
|---|---|---|
| `MODEL_NOT_AVAILABLE` | 模型已被服务商下线 | 换一个模型。`egg-alpha-003` 即属此类 |
| `MODEL_CALL_FAILED` (403) | 模型存在但当前 key 无调用权限 | 换模型或更新 key |
| `fetch failed` / 超时 | 瞬时网络故障或模型慢 | 客户端会自动重试一次（超时不重试，避免回合等待翻倍） |

**查可用模型**：`GET {baseUrl}/models`（带 Authorization）。真机上曾一次拿到 30 个模型，探测 8 个候选全部可用。

**注意：换模型不会丢密钥。** 前端保存/测试时会回传脱敏掩码（形如 `sk_tr_…****`），后端 `llm-manager.set` 把掩码与空值一律视为“未修改”，保留原 key；`test` 也会回退到已保存的真实密钥。历史上曾出现掩码回写覆盖真 key，导致 attributes 静默失效、世界书生成一直卡住。

**一键冒烟**：`node scripts/verify-wb.mjs`（真模型生成一次微型世界书，约 10s，确认 attributes 角色可用）。
