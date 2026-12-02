// 客户端消息校验（DOC-04 4.1）。非法消息不进入业务层。
export const ACTIONS = ['speak', 'use', 'attack', 'observe', 'custom', 'move'];

export class ProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

function isStr(value, min = 1, max = 500) {
  return typeof value === 'string' && value.trim().length >= min && value.length <= max;
}

function validateHello(payload) {
  const name = isStr(payload.name, 1, 24) ? payload.name.trim() : null;
  if (!name) throw new ProtocolError('bad_name', '昵称必须是 1..24 字');
  const sessionId =
    typeof payload.sessionId === 'string' && payload.sessionId.length >= 8 && payload.sessionId.length <= 64
      ? payload.sessionId
      : '';
  let card = null;
  if (payload.card !== undefined && payload.card !== null) {
    if (typeof payload.card !== 'object' || Array.isArray(payload.card)) {
      throw new ProtocolError('bad_card', 'card 必须是对象');
    }
    if (JSON.stringify(payload.card).length > 256 * 1024) {
      throw new ProtocolError('bad_card', 'card 过大（上限 256KB）');
    }
    card = payload.card;
  }
  return {
    roomId: isStr(payload.roomId, 1, 64) ? payload.roomId : 'r_tavern',
    token: typeof payload.token === 'string' ? payload.token.slice(0, 128) : '',
    sessionId,
    name,
    role: payload.role === 'host' ? 'host' : 'player',
    card,
  };
}

function validateAction(payload) {
  if (!isStr(payload.actionId, 1, 64)) throw new ProtocolError('bad_action_id', 'actionId 非法');
  if (!isStr(payload.actorId, 1, 64)) throw new ProtocolError('bad_actor', 'actorId 非法');
  if (!isStr(payload.intent, 1, 500)) throw new ProtocolError('bad_intent', 'intent 必须是 1..500 字');
  if (!ACTIONS.includes(payload.kind)) throw new ProtocolError('bad_kind', `未知动作类型: ${payload.kind}`);
  const targets = Array.isArray(payload.targets) ? payload.targets : [];
  if (targets.length > 8) throw new ProtocolError('too_many_targets', '目标最多 8 个');
  const normalizedTargets = targets.map((target) => {
    if (!target || !isStr(target.entityId, 1, 64)) {
      throw new ProtocolError('bad_target', '目标非法');
    }
    const distance = target.distance === 'cross_region' ? 'cross_region' : 'same_region';
    return { entityId: target.entityId, distance };
  });
  return {
    actionId: payload.actionId,
    actorId: payload.actorId,
    regionId: typeof payload.regionId === 'string' ? payload.regionId : undefined,
    targets: normalizedTargets,
    intent: payload.intent.trim(),
    kind: payload.kind,
  };
}

export function parseClientMessage(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ProtocolError('bad_json', '消息不是合法 JSON');
  }
  if (!data || typeof data.type !== 'string') throw new ProtocolError('bad_message', '缺少 type');

  switch (data.type) {
    case 'hello':
      return { type: 'hello', payload: validateHello(data) };
    case 'resume': {
      const lastSeq = Number(data.lastSeq ?? 0);
      if (!Number.isInteger(lastSeq) || lastSeq < 0) throw new ProtocolError('bad_seq', 'lastSeq 非法');
      return { type: 'resume', payload: { lastSeq } };
    }
    case 'action.submit':
      return { type: 'action.submit', payload: validateAction(data) };
    case 'region.move': {
      if (!isStr(data.toRegionId, 1, 64)) throw new ProtocolError('bad_region', 'toRegionId 非法');
      return { type: 'region.move', payload: { toRegionId: data.toRegionId } };
    }
    case 'state.patch': {
      if (!isStr(data.path, 1, 128)) throw new ProtocolError('bad_path', 'path 非法');
      if (!['set', 'add', 'remove'].includes(data.op)) throw new ProtocolError('bad_op', 'op 非法');
      return { type: 'state.patch', payload: { op: data.op, path: data.path, value: data.value } };
    }
    case 'worldview.set': {
      if (!data.card || typeof data.card !== 'object' || Array.isArray(data.card)) {
        throw new ProtocolError('bad_card', 'card 必须是对象');
      }
      if (JSON.stringify(data.card).length > 256 * 1024) throw new ProtocolError('bad_card', 'card 过大（上限 256KB）');
      return { type: 'worldview.set', payload: { card: data.card } };
    }
    case 'worldview.preset': {
      if (!isStr(data.presetId, 1, 64)) throw new ProtocolError('bad_preset', 'presetId 非法');
      return { type: 'worldview.preset', payload: { presetId: data.presetId } };
    }
    case 'worldbook.generate': {
      const text = typeof data.text === 'string' ? data.text : '';
      if (!text.trim()) throw new ProtocolError('bad_text', '请输入想要的世界描述');
      if (text.length > 2000) throw new ProtocolError('bad_text', '文本过长（上限 2000 字）');
      return { type: 'worldbook.generate', payload: { text } };
    }
    case 'worldbook.get':
      return { type: 'worldbook.get', payload: {} };
    case 'worldbook.set': {
      const entries = Array.isArray(data.entries) ? data.entries : [];
      if (JSON.stringify(entries).length > 256 * 1024) throw new ProtocolError('bad_worldbook', '世界书过大（上限 256KB）');
      return {
        type: 'worldbook.set',
        payload: { entries, storyline: typeof data.storyline === 'string' ? data.storyline : undefined },
      };
    }
    case 'member.prepare':
      return { type: 'member.prepare', payload: {} };
    case 'world.templates':
      return { type: 'world.templates', payload: {} };
    case 'world.save': {
      const name = typeof data.name === 'string' ? data.name.slice(0, 64) : '';
      return { type: 'world.save', payload: { name } };
    }
    case 'world.apply': {
      if (!isStr(data.templateId, 1, 64)) throw new ProtocolError('bad_template', 'templateId 非法');
      return { type: 'world.apply', payload: { templateId: data.templateId } };
    }
    case 'world.delete': {
      if (!isStr(data.templateId, 1, 64)) throw new ProtocolError('bad_template', 'templateId 非法');
      return { type: 'world.delete', payload: { templateId: data.templateId } };
    }
    case 'role.create': {
      if (data.personality !== undefined && typeof data.personality !== 'string') {
        throw new ProtocolError('bad_personality', 'personality 必须是字符串');
      }
      if (data.appearance !== undefined && typeof data.appearance !== 'string') {
        throw new ProtocolError('bad_appearance', 'appearance 必须是字符串');
      }
      if (data.attributes !== undefined && (typeof data.attributes !== 'object' || Array.isArray(data.attributes))) {
        throw new ProtocolError('bad_attributes', 'attributes 必须是对象');
      }
      const attrs = data.attributes ?? {};
      if (Object.keys(attrs).length > 64) throw new ProtocolError('bad_attributes', 'attributes 维度过多');
      for (const value of Object.values(attrs)) {
        if (typeof value !== 'number' || !Number.isInteger(value)) {
          throw new ProtocolError('bad_attributes', 'attributes 值必须是整数');
        }
      }
      return {
        type: 'role.create',
        payload: {
          personality: typeof data.personality === 'string' ? data.personality : '',
          appearance: typeof data.appearance === 'string' ? data.appearance : '',
          attributes: attrs,
        },
      };
    }
    case 'game.start':
      return { type: 'game.start', payload: {} };
    case 'game.end': {
      const reason = typeof data.reason === 'string' ? data.reason : '';
      return { type: 'game.end', payload: { reason: reason.slice(0, 200) } };
    }
    case 'game.restart':
      return { type: 'game.restart', payload: {} };
    case 'aiMate.add': {
      const raw = data.personality ?? data.payload?.personality ?? '';
      const personality = typeof raw === 'string' ? raw : '';
      if (personality && !['aggressive', 'peaceful', 'cautious', 'curious'].includes(personality)) {
        throw new ProtocolError('bad_personality', `personality 非法：${personality}`);
      }
      return { type: 'aiMate.add', payload: { personality } };
    }
    case 'ping':
      return { type: 'ping', payload: { t: Number(data.t) || Date.now() } };
    default:
      throw new ProtocolError('unknown_type', `未知消息类型: ${data.type}`);
  }
}
