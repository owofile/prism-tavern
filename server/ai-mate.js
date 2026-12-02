// AI 队友人格系统（L2）：人格/角色预设、上下文构建、行动生成（走 narrator LLM）。
// 两层：通用性格（trait）+ 致敬著名二次元角色的英雄模板（hero，非复刻剧情，仅神韵）。
// 每个模板带说话风格 style、行为倾向 manner、示例台词 lines、属性偏好 attrKeys，让 AI 思考/加点/行动更立体。
import { createEntity } from './state.js';
import { log } from './logger.js';

export const AI_PERSONALITIES = [
  // 通用性格
  { id: 'aggressive', kind: 'trait', name: '激进', prompt: '你性情急躁，倾向直接动手、主动出击，少废话。', style: '短促直接', manner: '优先行动/攻击，抢在前列', lines: ['废话少说，上！'], attrKeys: ['str', 'dex', '力', '敏'] },
  { id: 'peaceful', kind: 'trait', name: '平和', prompt: '你温和理性，倾向交流、观察，避免无谓冲突。', style: '温和有礼', manner: '优先说话/观察，劝解调和', lines: ['别急，我们先把话说清楚。'], attrKeys: ['cha', 'wis', '魅', '感'] },
  { id: 'cautious', kind: 'trait', name: '谨慎', prompt: '你谨慎多疑，先观察评估，再相机而动。', style: '低声提醒', manner: '优先观察，评估后行动', lines: ['先别轻举妄动……让我看看。'], attrKeys: ['wis', 'dex', '感', '敏'] },
  { id: 'curious', kind: 'trait', name: '好奇', prompt: '你好奇心重，爱探索、打探消息、四处张望。', style: '兴奋追问', manner: '优先观察/探索，主动搭话', lines: ['这是什么？快让我看看！'], attrKeys: ['int', 'wis', '智', '感'] },
  // 致敬角色（神韵致敬，原创措辞）
  {
    id: 'kirito', kind: 'hero', name: '桐谷和人也', title: '黑衣剑士',
    prompt: '你是身经百战的剑士，习惯独来独往却把同伴的性命看得比什么都重，决断极快，宁可自己扛下风险。',
    style: '冷静简短，偶尔自嘲，护同伴时不容置疑', manner: '危急时优先冲向威胁/挡在同伴前，平时先观察再一击 decisive',
    lines: ['……交给我。', '别死在这里，还没到终点。', '（拔剑，挡在前方）退后。'],
    attrKeys: ['dex', 'str', '敏', '力', '剑'],
  },
  {
    id: 'asuna', kind: 'hero', name: '亚丝娜', title: '闪光之剑',
    prompt: '你是温柔而坚韧的剑士领袖，为他人着想，遇事冷静有条理，关键时刻毫不退缩。',
    style: '温和坚定，先安抚再决策', manner: '优先协调/守护同伴，必要时果断出手',
    lines: ['大家别慌，听我说。', '我来断后，你们先走！'],
    attrKeys: ['dex', 'cha', '敏', '魅', '剑'],
  },
  {
    id: 'levi', kind: 'hero', name: '利威尔', title: '兵长',
    prompt: '你是以冷酷高效闻名的老兵，务实到近乎毒舌，有严重洁癖，但比谁都珍惜部下性命。',
    style: '短促冷淡、带刺、命令式', manner: '果断出手解决威胁，讨厌拖泥带水，先清理障碍',
    lines: ['蠢货，跟上。', '啧，脏死了。', '别废话，动手。'],
    attrKeys: ['str', 'dex', 'con', '力', '敏', '体'],
  },
  {
    id: 'misaka', kind: 'hero', name: '御坂美琴', title: '超电磁炮',
    prompt: '你是正义感爆棚又有点傲娇的少女，看到不平就忍不住出手，爱面子但心地善良。',
    style: '傲娇活泼，嘴上不饶人行动很诚实', manner: '优先挺身而出，行动带点冲动与炫技',
    lines: ['哼，这次就帮帮你。', '看招——！'],
    attrKeys: ['int', 'dex', '智', '敏'],
  },
  {
    id: 'l', kind: 'hero', name: 'L', title: '名侦探',
    prompt: '你是怪僻却绝顶聪明的侦探，观察入微、推理缜密，用反常识的方式直击真相。',
    style: '迟缓迂回、逻辑流、爱下判断', manner: '优先观察/推理线索，行动前先在脑中演算',
    lines: ['……有意思。', '从概率上看，凶手就在这群人里。'],
    attrKeys: ['int', 'wis', '智', '感'],
  },
  {
    id: 'anya', kind: 'hero', name: '阿尼亚', title: '读心的孩子',
    prompt: '你是能读心的天真小女孩，好奇心重、爱吃甜食、表情丰富，用孩子的方式搅动全局。',
    style: '稚气可爱，第三人称自称，惊叹连连', manner: '优先观察/搭话，被好奇或美食驱动',
    lines: ['哇——！', '阿尼亚，读懂了哦。', '回家花生！'],
    attrKeys: ['wis', 'cha', '感', '魅'],
  },
];

export const AI_CHARACTER_IDS = AI_PERSONALITIES.map((p) => p.id);

export function personalityById(id) {
  return AI_PERSONALITIES.find((p) => p.id === id) ?? AI_PERSONALITIES[0];
}

// 前端下拉用：分组 { trait:[...], hero:[...] }，脱敏仅 id/name/title/kind。
export function aiPersonalityList() {
  return AI_PERSONALITIES.map((p) => ({ id: p.id, name: p.name, title: p.title ?? '', kind: p.kind }));
}

// 从房间状态构建 AI 行动上下文（含规则/世界观/场景/自身/人格/在场）。
export function buildAIMateContext({ room, mate, personality }) {
  const state = room.state;
  const entity = state.entities[mate.entityId];
  const worldview = state.worldview ?? {};
  const regionId = entity?.regionId ?? 'hall';
  const visible = Object.values(state.entities)
    .filter((e) => e.id !== mate.entityId && e.regionId === regionId)
    .map((e) => `${e.name}(${e.kind})`);
  const attrs = entity?.attrs ?? {};
  const attrText = Object.entries(attrs).map(([k, v]) => `${k} ${v}`).join(' ') || '（无属性）';
  const nearby = Object.values(state.entities)
    .filter((e) => e.id !== mate.entityId)
    .map((e) => `${e.name}@${e.regionId ?? '?'}`)
    .slice(0, 12)
    .join('、');
  return {
    name: entity?.name ?? 'AI 队友',
    personality: personality.name,
    title: personality.title ?? '',
    rules: '每轮提交一个行动：说话/行动/攻击/观察/自定义；攻击/行动的目标需在同一区域。',
    worldview: worldview.name ?? '（未设定）',
    scene: worldview.scenario ?? '',
    region: regionId,
    visible: visible.length ? visible.join('、') : '（空旷，无其他角色）',
    attrs: attrText,
    personalityHint: personality.prompt,
    style: personality.style ?? '',
    manner: personality.manner ?? '',
    lines: Array.isArray(personality.lines) ? personality.lines : [],
    nearby,
  };
}

export function buildAIMatePrompt(ctx) {
  const identity = ctx.title ? `「${ctx.name}」（${ctx.title}）` : `「${ctx.name}」`;
  const voice = ctx.lines && ctx.lines.length ? `\n【台词范例，模仿其口吻与用词，勿照抄】${ctx.lines.map((l) => `「${l}」`).join(' ')}` : '';
  const system = [
    `你是${identity}，性格【${ctx.personality}】，在一家多人分视角 AI 酒馆的房间里，以第一人称代入该角色思考与行动。`,
    `【规则】${ctx.rules}`,
    `【世界观】${ctx.worldview}${ctx.scene ? `（${ctx.scene}）` : ''}`,
    `【场景】你所在区域：${ctx.region}；可见：${ctx.visible}`,
    `【你的角色】属性：${ctx.attrs}`,
    `【性格】${ctx.personalityHint}`,
    ctx.style ? `【说话风格】${ctx.style}` : '',
    ctx.manner ? `【行为倾向】${ctx.manner}` : '',
    voice,
    '要求：intent 用一句话表达你此刻的想法或台词，必须符合该角色的性格、说话风格与行为倾向，有画面感、不机械。',
    '只输出一个 JSON 行动对象，不要解释。',
    '格式：{"kind":"observe","targets":[],"intent":"一句话意图"}',
    'kind 取值：speak(说话)/use(行动)/attack(攻击)/observe(观察)/custom(自定义)。',
    'attack/use 时 targets 填同区域目标 entityId；speak 时 intent 是你的台词。',
  ]
    .filter(Boolean)
    .join('\n');
  // 注意：厂商 json_object 模式要求存在 user 消息（单 system 会被拒 400），故追加一条 user。
  return [
    { role: 'system', content: system },
    { role: 'user', content: `以${identity}的口吻与性格，根据场景输出一个 JSON 行动对象（不要解释）。` },
  ];
}

const DEFAULT_ACTION = { kind: 'observe', targets: [], intent: '观察四周' };

function parseActionJson(content) {
  if (!content) return null;
  try {
    return JSON.parse(content);
  } catch {
    /* fallthrough */
  }
  const m = String(content).match(/\{[\s\S]*\}/);
  if (m) {
    try {
      return JSON.parse(m[0]);
    } catch {
      /* fallthrough */
    }
  }
  return null;
}

function sanitizeAction(action, ctx) {
  const kinds = new Set(['speak', 'use', 'attack', 'observe', 'custom']);
  const kind = kinds.has(action?.kind) ? action.kind : 'observe';
  const intent = String(action?.intent ?? '').slice(0, 160);
  const targets = Array.isArray(action?.targets)
    ? action.targets
        .filter((t) => t && typeof t.entityId === 'string')
        .slice(0, 3)
    : [];
  if (intent && !['speak', 'custom'].includes(kind) && !targets.length) {
    // 非说话/自定义且有意图但无目标：尝试从上下文附近补一个同区域目标
    const local = ctx?.nearby ? ctx.nearby : '';
    void local;
  }
  return { kind, targets, intent };
}

// 用 narrator LLM 生成一个 JSON 行动；失败/超时降级默认观察。
// timeoutMs：narrator（如 neohorse 带 reasoning 链）响应常在 8~14s，故给足 20s；真挂才降级。
export async function generateAIAction({ llm, ctx, timeoutMs = 20000, telemetry = null }) {
  if (!llm?.chatJson) return DEFAULT_ACTION;
  try {
    const task = llm.chatJson({ messages: buildAIMatePrompt(ctx), temperature: 0.8, telemetry });
    const { content } = await Promise.race([
      task,
      new Promise((_, reject) => setTimeout(() => reject(new Error('ai-action-timeout')), timeoutMs)),
    ]);
    const parsed = parseActionJson(content);
    if (!parsed) return DEFAULT_ACTION;
    return sanitizeAction(parsed, ctx);
  } catch (error) {
    log.warn('ai-mate', `AI 行动生成失败：${error?.message ?? error}，降级默认行动`);
    return DEFAULT_ACTION;
  }
}

// 房间集成：host 在 lobby 添加 AI 队友（实体 + 虚拟成员 + 回合序）。支持多个（不同人格）。
export function addAIMateToRoom(room, hostMember, personalityId = 'aggressive') {
  if (!hostMember || hostMember.role !== 'host') return { error: 'host_only', reason: '只有房主可以添加 AI 队友' };
  if (!['lobby', 'creating', 'ready'].includes(room.state.phase)) {
    return { error: 'phase_locked', reason: `当前阶段不可添加（${room.state.phase}）` };
  }
  if (!Array.isArray(room.aiMates)) room.aiMates = [];
  const personality = personalityById(personalityId);
  if (room.aiMates.some((m) => m.personalityId === personality.id)) {
    return { error: 'ai_mate_exists', reason: `AI 队友「${personality.name}」已在场` };
  }
  const isHero = personality.kind === 'hero';
  const start = room.state.startRegion && room.state.regions[room.state.startRegion] ? room.state.startRegion : Object.keys(room.state.regions)[0] || 'hall';
  const entity = createEntity(room.state, { name: isHero ? personality.name : `AI·${personality.name}`, kind: 'player', regionId: start });
  const member = {
    id: `s_ai_${entity.id}`,
    name: entity.name,
    role: 'player',
    entityId: entity.id,
    online: true,
    cursor: 0,
    created: false,
    ready: true,
    ai: true,
    send: () => {},
  };
  room.members.set(member.id, member);
  room.state.turn.order.push(entity.id);
  room.aiMates.push({ entityId: entity.id, memberId: member.id, personalityId: personality.id });
  room.appendEvent({
    type: 'member_joined',
    actorId: entity.id,
    regionId: entity.regionId,
    audience: { kind: 'public' },
    narration: { text: `${entity.name} 走进酒馆，在你身旁落座。` },
    cause: { mode: 'presence' },
  });
  room.broadcastPresence();
  room.scheduleSnapshot(true);
  log.info('room', `AI 队友加入 ${room.id}：${entity.name}(${personality.name})`);
  // 若属性模板已就绪（creating/ready 阶段加入），立即自动建角
  if (typeof room.autoCreateAiRoles === 'function') room.autoCreateAiRoles();
  return { ok: true, entityId: entity.id, personality: personality.id };
}

// 房间集成：响应型跟随。本批含玩家（非 AI）行动结算后，每个 AI 依次自动跟一次。
export async function maybeAIAct(room, actions) {
  const mates = Array.isArray(room.aiMates) ? room.aiMates : [];
  if (!mates.length || !Array.isArray(actions)) return;
  const isAI = (id) => mates.some((m) => m.entityId === id);
  const hasPlayer = actions.some((a) => !isAI(a.actorId));
  if (!hasPlayer) return;
  if (room.state.phase !== 'playing') return;
  for (const mateRef of mates) {
    if (room.state.phase !== 'playing') return;
    const mate = room.memberByEntity(mateRef.entityId);
    if (!mate) continue;
    const personality = personalityById(mateRef.personalityId);
    const ctx = buildAIMateContext({ room, mate: mateRef, personality });
    const action = await generateAIAction({
      llm: room.llm?.role ? room.llm.role('narrator') : room.llm,
      ctx,
      telemetry: { roomId: room.id, purpose: 'ai-mate', actorId: mateRef.entityId },
    });
    if (room.state.phase !== 'playing') return;
    const payload = {
      type: 'action.submit',
      actionId: `ac_ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      actorId: mateRef.entityId,
      regionId: room.state.entities[mateRef.entityId]?.regionId ?? 'hall',
      kind: action.kind,
      targets: action.targets,
      intent: action.intent,
    };
    await room.submitAction(mate, payload);
  }
}
