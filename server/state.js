// M1：真值、补丁与不变量（DOC-02）。
// 约束：patch 是状态变更的唯一表达形式；状态模块不生成叙事、不调用模型。
import { randomBytes } from 'node:crypto';

export const ENTITY_STATUS = ['alive', 'incapacitated', 'dead', 'captured', 'mind_controlled', 'retired'];
export const ENTITY_KINDS = ['player', 'npc', 'item'];

const ENTITY_FIELDS = new Set(['name', 'regionId', 'status', 'attrs', 'inventory', 'flags']);
export const RULE_FIELDS = new Set([
  'mode',
  'allowPvp',
  'allowCrossRegion',
  'damageCap',
  'beatWindowMs',
  'requireCheck',
  'maxActionsPerBeat',
]);

export class PatchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PatchError';
    this.code = code;
  }
}

export function createRoomState(roomId, { beatWindowMs = 1200 } = {}) {
  return {
    roomId,
    seq: 0,
    beat: 0,
    phase: 'lobby',
    worldview: null,
    rules: {
      mode: 'free',
      allowPvp: false,
      allowCrossRegion: false,
      damageCap: 30,
      beatWindowMs,
      requireCheck: true,
      maxActionsPerBeat: 6,
    },
    regions: {
      hall: { id: 'hall', name: '中央区域', connectsTo: ['cellar', 'alley', 'square'], desc: '' },
      cellar: { id: 'cellar', name: '地下区域', connectsTo: ['hall', 'vault'], desc: '' },
      alley: { id: 'alley', name: '外围区域', connectsTo: ['hall', 'square', 'vault'], desc: '' },
      vault: { id: 'vault', name: '深处区域', connectsTo: ['cellar', 'alley'], desc: '' },
      square: { id: 'square', name: '开阔区域', connectsTo: ['hall', 'alley'], desc: '' },
    },
    startRegion: 'hall',
    entities: {},
    // 知识状态只存在于服务端，不随快照下发（DOC-02 2.4）
    knowledge: {},
    // 总故事摘要（长局上下文压缩产物，随快照持久化）
    storySummary: { text: '', fromSeq: 0, beat: 0 },
    // 人际关系图：{ [entityId]: [{targetId,label,strength,note,updatedBeat}] }
    relationships: {},
    // 记忆档案：{ [entityId]: [{id,category,text,tags,beat}] }
    memories: {},
    turn: { order: [], index: 0, round: 1 },
  };
}

// 恢复旧快照时的真值迁移：清理早期硬编码常驻 NPC（非世界书生成），保证 startRegion 指向存在区域。
export function migrateWorldState(state) {
  for (const [id, entity] of Object.entries(state.entities)) {
    if (entity.kind === 'npc' && entity.name === '老酒保' && !entity.flags?.wb) {
      delete state.entities[id];
      delete state.memories?.[id];
      delete state.relationships?.[id];
    }
  }
  if (!state.startRegion || !state.regions[state.startRegion]) {
    state.startRegion = Object.keys(state.regions)[0] || 'hall';
  }
  return state;
}

export function createEntity(
  state,
  { name, kind = 'player', regionId = 'hall', attrs = {}, inventory = [], flags = {} } = {},
) {
  if (!state.regions[regionId]) throw new PatchError('unknown-region', `未知区域: ${regionId}`);
  if (!ENTITY_KINDS.includes(kind)) throw new PatchError('bad-kind', `未知实体类型: ${kind}`);
  const id = `e_${randomBytes(4).toString('hex')}`;
  const displayName = String(name ?? '').trim().slice(0, 24) || '无名者';
  state.entities[id] = {
    id,
    kind,
    name: displayName,
    regionId,
    status: 'alive',
    attrs: { hp: 30, maxHp: 30, ...attrs },
    inventory: [...inventory],
    flags: { ...flags },
    // 人物简介（NPC/角色一句话故事，供叙事召回与关系图）
    story: '',
  };
  state.knowledge[id] = { knownEventIds: [], knownSecrets: [], beliefs: {} };
  return state.entities[id];
}

export function parsePointer(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new PatchError('bad-pointer', `非法路径: ${String(path)}`);
  }
  return path
    .slice(1)
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        throw new PatchError('bad-pointer', `路径转义错误: ${path}`);
      }
    });
}

export function pointerOf(...segments) {
  return '/' + segments.map((s) => encodeURIComponent(String(s))).join('/');
}

// 白名单校验：只允许既定实体与房间规则字段（DOC-05 5.2）
export function assertWritablePath(state, tokens) {
  if (!Array.isArray(tokens) || tokens.length < 2) {
    throw new PatchError('path-depth', '路径层级不足');
  }
  if (tokens[0] === 'entities') {
    const [, id, field, sub, extra] = tokens;
    if (!state.entities[id]) throw new PatchError('unknown-entity', `不存在的实体: ${id}`);
    if (!ENTITY_FIELDS.has(field)) throw new PatchError('field-forbidden', `禁止写入字段: ${field}`);
    if (extra !== undefined) throw new PatchError('path-depth', '路径过深');
    if (field === 'attrs' || field === 'flags') {
      if (sub === undefined) throw new PatchError('path-depth', `需要具体键名: /entities/${id}/${field}/<key>`);
      if (!/^[A-Za-z0-9_]{1,32}$/.test(sub)) throw new PatchError('bad-key', `字段名非法: ${sub}`);
    } else if (sub !== undefined) {
      throw new PatchError('path-depth', `字段 ${field} 不接受子键`);
    }
    return state.entities[id];
  }
  if (tokens[0] === 'rules' && tokens.length === 2) {
    if (!RULE_FIELDS.has(tokens[1])) throw new PatchError('field-forbidden', `禁止写入规则: ${tokens[1]}`);
    return null;
  }
  throw new PatchError('path-forbidden', `禁止写入路径根: ${tokens[0]}`);
}

function assertRuleValue(field, value) {
  switch (field) {
    case 'mode':
      if (value !== 'free' && value !== 'turn') throw new PatchError('bad-value', 'mode 只能是 free 或 turn');
      return;
    case 'allowPvp':
    case 'allowCrossRegion':
    case 'requireCheck':
      if (typeof value !== 'boolean') throw new PatchError('bad-value', `${field} 必须是布尔值`);
      return;
    case 'damageCap':
      if (!Number.isInteger(value) || value < 0 || value > 1000) {
        throw new PatchError('bad-value', 'damageCap 必须是 0..1000 的整数');
      }
      return;
    case 'beatWindowMs':
      if (!Number.isInteger(value) || value < 100 || value > 30000) {
        throw new PatchError('bad-value', 'beatWindowMs 必须是 100..30000 的整数');
      }
      return;
    case 'maxActionsPerBeat':
      if (!Number.isInteger(value) || value < 1 || value > 12) {
        throw new PatchError('bad-value', 'maxActionsPerBeat 必须是 1..12 的整数');
      }
      return;
    default:
      throw new PatchError('field-forbidden', `未定义规则: ${field}`);
  }
}

function writeSet(state, tokens, value) {
  if (tokens[0] === 'rules') {
    assertRuleValue(tokens[1], value);
    state.rules[tokens[1]] = value;
    return;
  }
  const entity = assertWritablePath(state, tokens);
  const field = tokens[2];
  switch (field) {
    case 'status':
      if (!ENTITY_STATUS.includes(value)) throw new PatchError('bad-value', `非法状态: ${value}`);
      entity.status = value;
      return;
    case 'regionId':
      if (typeof value !== 'string' || !state.regions[value]) {
        throw new PatchError('unknown-region', `未知区域: ${String(value)}`);
      }
      entity.regionId = value;
      return;
    case 'name':
      if (typeof value !== 'string' || !value.trim()) throw new PatchError('bad-value', '名称不能为空');
      entity.name = value.trim().slice(0, 24);
      return;
    case 'inventory':
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
        throw new PatchError('bad-value', 'inventory 必须是字符串数组');
      }
      entity.inventory = [...value];
      return;
    case 'attrs': {
      const key = tokens[3];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new PatchError('bad-value', `attrs.${key} 必须是有限数值`);
      }
      entity.attrs[key] = value;
      return;
    }
    case 'flags': {
      const key = tokens[3];
      if (value !== null && typeof value === 'object') {
        entity.flags[key] = structuredClone(value);
      } else {
        entity.flags[key] = value;
      }
      return;
    }
    default:
      throw new PatchError('field-forbidden', `禁止写入字段: ${field}`);
  }
}

function writeAdd(state, tokens, value) {
  if (tokens[0] !== 'entities') throw new PatchError('unsupported-add', 'add 只支持实体字段');
  const entity = assertWritablePath(state, tokens);
  const field = tokens[2];
  if (field === 'attrs') {
    const key = tokens[3];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new PatchError('bad-value', '数值字段的 add 必须是有限数值');
    }
    const current = entity.attrs[key] ?? 0;
    if (typeof current !== 'number') throw new PatchError('bad-value', `attrs.${key} 不是数值字段`);
    entity.attrs[key] = current + value;
    return;
  }
  if (field === 'inventory') {
    if (typeof value !== 'string') throw new PatchError('bad-value', 'inventory 的 add 必须是字符串');
    if (!entity.inventory.includes(value)) entity.inventory.push(value);
    return;
  }
  if (field === 'flags') {
    const key = tokens[3];
    if (typeof value !== 'number' || typeof entity.flags[key] !== 'number') {
      throw new PatchError('bad-value', 'flags 的增量 add 只支持数值字段');
    }
    entity.flags[key] += value;
    return;
  }
  throw new PatchError('unsupported-add', `字段 ${field} 不支持 add`);
}

function writeRemove(state, tokens, value) {
  if (tokens[0] !== 'entities') throw new PatchError('unsupported-remove', 'remove 只支持实体字段');
  const entity = assertWritablePath(state, tokens);
  const field = tokens[2];
  if (field === 'inventory') {
    entity.inventory = entity.inventory.filter((item) => item !== value);
    return;
  }
  if (field === 'flags' || field === 'attrs') {
    delete entity[field][tokens[3]];
    return;
  }
  throw new PatchError('unsupported-remove', `字段 ${field} 不支持 remove`);
}

export function assertInvariants(state) {
  for (const entity of Object.values(state.entities)) {
    if (!ENTITY_STATUS.includes(entity.status)) {
      throw new PatchError('invariant', `实体 ${entity.id} 状态非法: ${entity.status}`);
    }
    if (!state.regions[entity.regionId]) {
      throw new PatchError('invariant', `实体 ${entity.id} 位于未知区域: ${entity.regionId}`);
    }
    const { hp, maxHp } = entity.attrs ?? {};
    if (typeof hp === 'number' && typeof maxHp === 'number') {
      if (hp < 0 || hp > maxHp) {
        throw new PatchError('invariant', `实体 ${entity.id} 生命越界: ${hp}/${maxHp}`);
      }
    }
    if (!Array.isArray(entity.inventory)) {
      throw new PatchError('invariant', `实体 ${entity.id} inventory 非数组`);
    }
  }
  if (state.rules.mode !== 'free' && state.rules.mode !== 'turn') {
    throw new PatchError('invariant', '房间模式非法');
  }
}

export function applyPatch(state, patch) {
  if (!Array.isArray(patch)) throw new PatchError('bad-patch', 'patch 必须是数组');
  for (const op of patch) {
    if (!op || typeof op !== 'object') throw new PatchError('bad-op', 'patch 条目必须是对象');
    const tokens = parsePointer(op.path);
    assertWritablePath(state, tokens);
    switch (op.op) {
      case 'set':
        writeSet(state, tokens, op.value);
        break;
      case 'add':
        writeAdd(state, tokens, op.value);
        break;
      case 'remove':
        writeRemove(state, tokens, op.value);
        break;
      default:
        throw new PatchError('bad-op', `未知 op: ${op.op}`);
    }
  }
  assertInvariants(state);
  return state;
}

// 对外投影：去掉 knowledge 等只存在于服务端的字段
export function publicView(state) {
  return {
    seq: state.seq,
    beat: state.beat,
    mode: state.rules.mode,
    rules: { ...state.rules },
    regions: structuredClone(state.regions),
    entities: structuredClone(state.entities),
    turn: { ...state.turn, order: [...state.turn.order] },
  };
}
