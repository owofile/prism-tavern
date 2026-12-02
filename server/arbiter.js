// 仲裁流水线（DOC-05）：硬规则 -> 软规则（模型）-> 输出校验，失败降级为纯规则。
// 本模块不直接写房间真值；它只产出补丁提案，由 room 走 applyPatch 统一落地。
import { applyPatch, assertWritablePath, parsePointer, PatchError } from './state.js';
import { assembleContext } from './context.js';
import { isVisible, findNarrationLeaks, knowledgeIntersection } from './perception.js';
import { templateNarration } from './narrator.js';
import { ACTIONS } from './protocol.js';
import { isValidCheck, abilityCheck } from './dice.js';

export const STATUS_ACTION_GATE = {
  alive: null,
  incapacitated: ['speak', 'observe'],
  captured: ['speak', 'observe'],
  mind_controlled: [],
  dead: [],
  retired: [],
};

const STATUS_REASON = {
  incapacitated: '你处于濒死状态，只能说话或观察',
  captured: '你已被俘，行动权限受限',
  mind_controlled: '你正处于精神控制，动作由 GM 代写',
  dead: '你已死亡，只能观战',
  retired: '你已退场',
};

export function canAct(entity) {
  if (!entity) return { ok: false, code: 'unknown_actor', reason: '角色不存在' };
  const gate = STATUS_ACTION_GATE[entity.status];
  if (gate === null) return { ok: true };
  return {
    ok: false,
    code: `actor_${entity.status}`,
    reason: STATUS_REASON[entity.status] ?? '当前状态无法行动',
    allowedKinds: gate,
  };
}

// 移动目的地解析（TASK-03）：玩家用对话表达移动意图，服务端在【相邻区域】内解析目的地。
// 只在 from.connectsTo 里匹配，天然防瞬移；匹配不到就给出可前往列表引导玩家。
export function resolveMoveTarget(intent, regions, fromId) {
  const from = regions[fromId];
  if (!from) return { ok: false, code: 'unknown_region', reason: '当前所在区域不存在' };
  const neighbors = (from.connectsTo ?? []).filter((id) => regions[id] && id !== fromId);
  const names = neighbors.map((id) => regions[id].name ?? id).filter(Boolean);
  const options = names.length ? names.join('、') : '无相连区域';
  const text = String(intent ?? '');
  // 先按区域 id 精确匹配，再按区域名匹配（id 短如 os 时要求长度 >=3 避免误匹配）
  let hit = null;
  for (const id of neighbors) {
    if (id.length >= 3 && text.includes(id)) { hit = regions[id]; break; }
  }
  if (!hit) {
    for (const id of neighbors) {
      const name = regions[id].name ?? '';
      if (name && text.includes(name)) { hit = regions[id]; break; }
    }
  }
  if (!hit) return { ok: false, code: 'move_no_target', reason: `无法识别目的地，可前往：${options}` };
  return { ok: true, toId: hit.id, toName: hit.name ?? hit.id, fromId: from.id, fromName: from.name ?? from.id };
}

export function hardRules({ state, action }) {
  const actor = state.entities[action.actorId];
  if (!actor) return { ok: false, code: 'unknown_actor', reason: '角色不存在' };

  if (!ACTIONS.includes(action.kind)) {
    return { ok: false, code: 'bad_kind', reason: `未知动作类型: ${action.kind}` };
  }

  const intent = String(action.intent ?? '').trim();
  if (intent.length < 1 || intent.length > 500) {
    return { ok: false, code: 'bad_intent', reason: '意图长度必须在 1..500 字之间' };
  }

  const gate = canAct(actor);
  if (!gate.ok) {
    if (gate.allowedKinds && gate.allowedKinds.includes(action.kind)) return { ok: true };
    return { ok: false, code: gate.code, reason: gate.reason };
  }

  // 移动（TASK-03）：目的地由对话意图解析、且只允许相邻区域；解析结果暂存 _move 供裁决注入补丁
  if (action.kind === 'move') {
    const resolved = resolveMoveTarget(intent, state.regions, actor.regionId);
    if (!resolved.ok) return { ok: false, code: resolved.code, reason: resolved.reason };
    action._move = { toId: resolved.toId, toName: resolved.toName, fromId: resolved.fromId, fromName: resolved.fromName };
    return { ok: true };
  }

  const targets = Array.isArray(action.targets) ? action.targets : [];
  for (const target of targets) {
    const targetEntity = state.entities[target.entityId];
    if (!targetEntity) {
      return { ok: false, code: 'unknown_target', reason: `目标不存在: ${target.entityId}` };
    }
    const distance = target.distance ?? 'same_region';
    if (distance === 'same_region' && targetEntity.regionId !== actor.regionId) {
      return { ok: false, code: 'out_of_range', reason: '目标不在同一区域，动作不可达' };
    }
    if (distance === 'cross_region') {
      if (!state.rules.allowCrossRegion) {
        return { ok: false, code: 'cross_region_denied', reason: '房间规则未开启跨区作用' };
      }
      if (targetEntity.kind === 'player' && !state.rules.allowPvp) {
        return { ok: false, code: 'pvp_disabled', reason: '房间未开启玩家互伤' };
      }
    }
  }
  return { ok: true };
}

// 纯规则裁决：只做可确定的最小改动，不猜测叙事细节
export function rulesOnlyVerdicts(actions, state) {
  return actions.map((action) => {
    if (action.kind === 'attack') {
      const target = state.entities[action.targets?.[0]?.entityId];
      if (!target) {
        return { verdict: 'reject', reason: '没有有效目标', patch: [], narration: '' };
      }
      if (target.kind === 'player' && !state.rules.allowPvp) {
        return { verdict: 'reject', reason: '房间未开启玩家互伤', patch: [], narration: '' };
      }
      const damage = Math.min(state.rules.damageCap, 6);
      return {
        verdict: 'partial',
        reason: `规则判定：造成 ${damage} 点伤害`,
        patch: [{ op: 'add', path: `/entities/${target.id}/attrs/hp`, value: -damage }],
        narration: '',
      };
    }
    return { verdict: 'allow', reason: '规则判定：行动成立', patch: [], narration: '' };
  });
}

function parseModelJson(text) {
  let s = String(text ?? '').trim();
  if (s.startsWith('```')) {
    s = s.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '');
  }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('model-output-not-json');
  return JSON.parse(s.slice(start, end + 1));
}

export function validateVerdict(raw, state) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'verdict-not-object' };
  if (!['allow', 'reject', 'partial'].includes(raw.verdict)) {
    return { ok: false, error: `verdict 非法: ${raw.verdict}` };
  }
  const patch = raw.patch === undefined ? [] : raw.patch;
  if (!Array.isArray(patch)) return { ok: false, error: 'patch 必须是数组' };
  if (patch.length > 32) return { ok: false, error: 'patch 条目过多' };

  for (const op of patch) {
    if (!op || typeof op !== 'object') return { ok: false, error: 'patch 条目必须是对象' };
    if (!['set', 'add', 'remove'].includes(op.op)) return { ok: false, error: `未知 op: ${op.op}` };
    try {
      const tokens = parsePointer(op.path);
      if (tokens[0] !== 'entities') throw new PatchError('path-forbidden', '模型只能写实体路径');
      assertWritablePath(state, tokens);
    } catch (error) {
      if (error instanceof PatchError) return { ok: false, error: `${error.code}: ${error.message}` };
      throw error;
    }
  }

  const requiresCheck = raw.requiresCheck === undefined ? null : raw.requiresCheck;
  if (requiresCheck !== null && !isValidCheck(requiresCheck)) {
    return { ok: false, error: 'requiresCheck 非法：需 { dc:1..40, ability:string }' };
  }

  return {
    ok: true,
    verdict: raw.verdict,
    reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : '',
    narration: typeof raw.narration === 'string' ? raw.narration.slice(0, 2000) : '',
    patch,
    audience: raw.audience,
    requiresCheck,
    emerge: raw.emerge && typeof raw.emerge === 'object' ? raw.emerge : null,
  };
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

const MODEL_AUDIENCE_KINDS = new Set(['public', 'region', 'entities']);

// 校验模型声明的受众（DOC-06 6.3）：kind 合法；entities 时 entityIds 必须非空、
// 全部存在、且必须是本 beat 动作参与者（不能把私密叙事发给无关者）。
// region 的 regionId 若缺失或未知，回退到发起者所在区域（模型不应因抄 schema 示例而崩仲裁）。
export function sanitizeAudience(raw, state, participantIds, defaultRegionId = 'hall') {
  if (raw === undefined || raw === null) return { kind: 'region', regionId: defaultRegionId };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('audience-not-object');
  const kind = raw.kind;
  if (!MODEL_AUDIENCE_KINDS.has(kind)) throw new Error(`audience.kind 非法: ${String(kind)}`);
  if (kind === 'region') {
    const regionId = typeof raw.regionId === 'string' && state.regions[raw.regionId] ? raw.regionId : defaultRegionId;
    return { kind: 'region', regionId };
  }
  if (kind === 'entities') {
    const ids = Array.isArray(raw.entityIds) ? raw.entityIds : [];
    if (!ids.length) throw new Error('audience.entityIds 不能为空');
    for (const id of ids) {
      if (!state.entities[id]) throw new Error(`audience 引用未知实体: ${id}`);
      if (!participantIds.has(id)) {
        throw new Error('audience 只能发给本 beat 的动作参与者');
      }
    }
    return { kind: 'entities', entityIds: [...new Set(ids)] };
  }
  return { kind: 'public' };
}

// 模型给的是意图，数值边界由代码裁决：越界裁剪、0 血转濒死，而不是整批拒绝
export function sanitizePatch(patch, state) {
  const out = [];
  const dropped = [];

  for (const op of patch) {
    let tokens;
    try {
      tokens = parsePointer(op.path);
    } catch {
      dropped.push(op);
      continue;
    }
    const isHpField = tokens[0] === 'entities' && tokens[2] === 'attrs' && tokens[3] === 'hp';
    if (isHpField && (op.op === 'set' || op.op === 'add')) {
      const entity = state.entities[tokens[1]];
      const maxHp = Number(entity?.attrs?.maxHp ?? 30);
      const base = op.op === 'set' ? Number(op.value) : Number(entity?.attrs?.hp ?? 0) + Number(op.value);
      if (Number.isFinite(base)) {
        out.push({ op: 'set', path: op.path, value: clampNumber(base, 0, Math.max(1, maxHp)) });
        continue;
      }
    }
    // 区域变更必须相邻：防止模型把角色瞬移到远区（否则地图能一路"直通底部"）
    if (tokens[0] === 'entities' && tokens[2] === 'regionId' && op.op === 'set') {
      const entity = state.entities[tokens[1]];
      const from = entity ? state.regions[entity.regionId] : null;
      const to = state.regions[op.value];
      if (!from || !to || !(from.connectsTo ?? []).includes(op.value)) {
        dropped.push(op);
        continue;
      }
    }
    out.push(op);
  }

  // 补齐派生状态：血量归零的角色进入濒死，而不是直接死亡（DOC-02 2.2）
  try {
    const clone = structuredClone(state);
    applyPatch(clone, out);
    for (const [id, entity] of Object.entries(clone.entities)) {
      const hp = entity.attrs?.hp;
      if (typeof hp === 'number' && hp <= 0 && entity.status === 'alive') {
        out.push({ op: 'set', path: `/entities/${id}/status`, value: 'incapacitated' });
      }
    }
  } catch {
    // 校验阶段已保证合法，这里失败只影响派生状态，不阻断原补丁
  }

  return { patch: out, dropped };
}

async function requestModelVerdict({ room, actions, llm, budgetTokens }) {
  const state = room.state;
  const viewer = {
    entityId: actions[0].actorId,
    role: room.memberByEntity(actions[0].actorId)?.role ?? 'player',
  };
  const events = room.log.recent(20).filter((event) => isVisible(event, viewer, state));
  const context = assembleContext({
    state,
    viewer,
    events,
    actions,
    budgetTokens,
    card: room.cardOf(actions[0].actorId),
    worldbook: room.worldbookEntries(),
    worldview: room.state.worldview,
    // 叙事预设：system 注入顶部 + user/assistant 作 few-shot 预填充；仅主 API（narrator）。
    narratorPresets: room.narratorPresets?.enabledPresets?.() ?? [],
  });
  const participantIds = new Set(actions.map((action) => action.actorId));
  let lastError;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const messages =
      attempt === 0
        ? context.messages
        : [
            {
              role: 'system',
              content: `${context.text}\n【上一次输出被拒绝】${lastError?.message ?? ''}\n只输出符合 schema 的 JSON，不要解释。`,
            },
            { role: 'user', content: '重新裁决，只返回 JSON。' },
          ];
    try {
      const { content } = await llm.chatJson({
        messages,
        telemetry: { roomId: room.id, purpose: 'arbiter', actorId: actions[0].actorId, attempt },
        timeoutMs: 50000, // 叙事仲裁值得等；neohorse 偶发 >30s，避免过早降级为规则模板
      });
      const checked = validateVerdict(parseModelJson(content), state);
      if (!checked.ok) throw new Error(checked.error);
      const defaultRegionId = state.entities[actions[0].actorId]?.regionId ?? 'hall';
      const audience = sanitizeAudience(checked.audience, state, participantIds, defaultRegionId);
      const sanitized = sanitizePatch(checked.patch, state);
      // 检定执行（M4）：模型声明 requiresCheck 则服务端掷骰，结果写进 check。
      // 种子派生自 actionId，同一动作可复现（DOC-04）。
      let check = null;
      if (checked.requiresCheck) {
        const actor = state.entities[actions[0].actorId];
        const score = actor?.attrs?.[checked.requiresCheck.ability] ?? 10;
        check = abilityCheck({
          seedKey: actions[0].actionId,
          ability: checked.requiresCheck.ability,
          score,
          dc: Number(checked.requiresCheck.dc),
        });
      }
      return {
        verdict: checked.verdict,
        reason: checked.reason,
        narration: checked.narration,
        patch: sanitized.patch,
        dropped: sanitized.dropped.length,
        audience,
        check,
        emerge: checked.emerge ?? null,
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('model-failed');
}

function regionEntityNames(state, regionId) {
  return new Set(
    Object.values(state.entities)
      .filter((entity) => entity.regionId === regionId)
      .map((entity) => entity.name),
  );
}

export async function arbitrateBatch({ room, actions, llm, budgetTokens = 3000 }) {
  const state = room.state;
  const rejected = [];
  const accepted = [];

  for (const action of actions) {
    const gate = hardRules({ state, action });
    if (!gate.ok) rejected.push({ action, code: gate.code, reason: gate.reason });
    else accepted.push(action);
  }

  const byRegion = new Map();
  for (const action of accepted) {
    const regionId = state.entities[action.actorId]?.regionId ?? 'hall';
    if (!byRegion.has(regionId)) byRegion.set(regionId, []);
    byRegion.get(regionId).push(action);
  }

  const groups = [];
  let mode = 'rules-only';

  for (const [regionId, groupActions] of byRegion) {
    let verdict = null;
    if (llm?.enabled) {
      try {
        verdict = await requestModelVerdict({ room, actions: groupActions, llm, budgetTokens });
        mode = 'model';
      } catch {
        verdict = null;
      }
    }

    if (!verdict) {
      const verdicts = rulesOnlyVerdicts(groupActions, state);
      const patch = verdicts.flatMap((item) => item.patch);
      const reasons = verdicts.map((item) => item.reason).filter(Boolean);
      verdict = {
        verdict: verdicts.every((item) => item.verdict === 'reject') ? 'reject' : 'allow',
        reason: reasons.join('；'),
        narration: '',
        patch,
        audience: { kind: 'region', regionId },
      };
      mode = 'rules-only';
    }

    const narration = verdict.narration?.trim() || templateNarration(groupActions, state);
    // 受众决定泄漏白名单：公共/区域用区域实体名；私密用受众的知识交集，
    // 确保叙事里不出现任何一个受众未知的名字（DOC-06 6.2）。
    let allowedNames;
    if (verdict.audience?.kind === 'entities') {
      allowedNames = knowledgeIntersection(state, verdict.audience.entityIds).names;
    } else {
      allowedNames = regionEntityNames(state, regionId);
    }
    // 移动落地（TASK-03）：对话动作的移动意图由服务端确定性注入补丁；叙事 AI 只负责叙述与 [位置] 标记
    const existingRegionPaths = new Set(
      (verdict.patch ?? [])
        .filter((op) => /\/entities\/[^/]+\/regionId$/.test(op.path))
        .map((op) => op.path),
    );
    const movePatch = [];
    if (verdict.verdict !== 'reject') {
      for (const action of groupActions) {
        const move = action._move;
        const path = `/entities/${action.actorId}/regionId`;
        if (!move || existingRegionPaths.has(path)) continue;
        movePatch.push({ op: 'set', path, value: move.toId });
      }
    }

    groups.push({
      regionId,
      actions: groupActions,
      verdict: verdict.verdict,
      reason: verdict.reason,
      narration,
      patch: [...(verdict.patch ?? []), ...movePatch],
      audience: verdict.audience ?? { kind: 'region', regionId },
      check: verdict.check ?? null,
      emerge: verdict.verdict === 'reject' ? null : verdict.emerge ?? null,
      leaks: findNarrationLeaks(narration, allowedNames, state),
    });
  }

  return { mode, rejected, groups };
}
