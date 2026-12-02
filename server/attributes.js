// 属性维度与购点（L0）：由世界观卡经 LLM 生成专属模板，玩家在 creating 阶段分配，超预算拒绝。
// cost: 'linear'（每点 1 分，从 min 起算）| 'curve'（D&D 5e 分段，M8 未实现，拒绝）。
import { abilityModifier } from './dice.js';

export { abilityModifier };

// 无 LLM（纯规则降级）或生成失败时的固定默认模板，保证可玩。
export const DEFAULT_ATTRIBUTE_TEMPLATE = {
  attributes: [
    { id: 'str', label: '力量', min: 3, max: 18, cost: 'linear' },
    { id: 'dex', label: '敏捷', min: 3, max: 18, cost: 'linear' },
    { id: 'con', label: '体质', min: 3, max: 18, cost: 'linear' },
    { id: 'int', label: '智力', min: 3, max: 18, cost: 'linear' },
  ],
  attributePoints: 27,
};

export function normalizeAttributeDefs(defs) {
  if (!Array.isArray(defs) || !defs.length) return null;
  const seen = new Set();
  const out = [];
  for (const def of defs) {
    if (!def || typeof def.id !== 'string' || !/^[A-Za-z0-9_]{1,24}$/.test(def.id)) {
      throw new Error('attr-def-id 非法：需要字母/数字/下划线 1..24 位的 id');
    }
    if (seen.has(def.id)) throw new Error(`属性维度重复: ${def.id}`);
    seen.add(def.id);
    const min = Number(def.min);
    const max = Number(def.max);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 40 || min > max) {
      throw new Error(`属性 ${def.id} 范围非法（min>=1, max<=40, min<=max）`);
    }
    const cost = def.cost === 'curve' ? 'curve' : 'linear';
    out.push({ id: def.id, label: String(def.label ?? def.id).slice(0, 24) || def.id, min, max, cost });
  }
  return out;
}

// 校验并标准化 LLM 返回的属性模板。非法抛错。
export function validateAttributeTemplate(template) {
  if (!template || typeof template !== 'object') throw new Error('属性模板为空');
  const attributes = normalizeAttributeDefs(template.attributes);
  if (!attributes) throw new Error('属性模板缺少属性维度');
  if (attributes.length < 3 || attributes.length > 8) throw new Error('属性维度需 3..8 个');
  const points = Number(template.attributePoints);
  if (!Number.isInteger(points) || points < 10 || points > 1000) {
    throw new Error('attributePoints 需为 10..1000 的整数');
  }
  return { attributes, attributePoints: points };
}

// 构建 LLM 属性模板生成提示词（M8，需重点打磨）：
// - 强调属性“贴合世界观题材/风格”，避免生搬通用力量/敏捷
// - 输出契约严格：只输出一个合法 JSON 对象，无 markdown、无额外说明
// - 约束明确：维度数 / id 格式 / 范围 / cost / 预算，均给出可校验的硬边界
// worldview 为标准化卡，rawCard 为原始卡（含可能的卡内属性建议与预算参考）。
export function buildAttributePrompt(rawCard, worldview, worldbookEntries = []) {
  const w = worldview ?? {};
  const trunc = (s, n = 1200) => (s ? String(s).slice(0, n) : '');
  const hints = rawCard?.data?.attributes ?? rawCard?.attributes ?? null;
  const hintText = Array.isArray(hints) && hints.length
    ? `\n- 已有属性建议（仅供参考，最终以你生成的为准）：${JSON.stringify(hints)}`
    : '';
  const cardPoints = Number(rawCard?.attributePoints ?? rawCard?.data?.attributePoints);
  const pointHint = Number.isInteger(cardPoints) ? `\n- 建议购点预算：${cardPoints}（可微调）` : '';
  // 世界书注入（丰富化）：让属性贴合世界书设定的力量/修炼体系。
  const bookText = (worldbookEntries ?? [])
    .slice(0, 30)
    .map((entry) => `- [${entry.category}] ${entry.keys.join('/') || '恒定'}：${entry.content}`)
    .join('\n');

  const user = [
    `【世界观】${trunc(w.name ?? '未命名')}`,
    `【总纲】${trunc(w.scenario ?? '（无）')}`,
    `【规则设定】${trunc(w.systemPrompt ?? '（无）')}`,
    `【目标】${trunc(w.goal ?? '（无）')}`,
    bookText ? `【世界书】\n${trunc(bookText, 2000)}` : '',
    hintText,
    pointHint,
    '',
    '请依据【世界观】与【世界书】的力量/修炼体系，为这个世界里的【玩家扮演角色】生成专属属性维度与购点预算。',
    '属性必须贴合世界观的题材与风格（例如：修仙世界用灵力/丹道/剑意，赛博朋克用黑客/枪械/社交，',
    '中世纪用力量/敏捷/信仰），不要生搬通用属性，也不要照抄上面的建议——只作为灵感参考。',
    '',
    '输出契约（只输出一个合法 JSON 对象；不要 markdown 代码块、不要额外文字、不要注释）：',
    '{',
    '  "attributes": [',
    '    { "id": "str", "label": "力量", "min": 3, "max": 18, "cost": "linear" }',
    '  ],',
    '  "attributePoints": 27',
    '}',
    '',
    '约束（违反任一即为非法输出）：',
    '- attributes 为 3..8 个维度；id 用小写字母/数字/下划线（1..24 位，全局唯一）',
    '- label 为中文名（≤24 字，便于玩家理解）',
    '- min 为 1..10 的整数；max 为大于 min 且不超过 40 的整数；cost 固定为 "linear"',
    '- attributePoints 为 10..1000 的整数（代表该角色可分配的总购点点数）',
    '- 维度应能区分角色优势、互不冗余；若世界观已有明确属性，可保留其神韵但需重新设计得更加贴合',
  ].join('\n');

  return [
    { role: 'system', content: '你是一位资深 TRPG 系统设计者，擅长依据世界观设定生成贴合题材的角色属性模板。你只输出合法 JSON，不输出任何其他内容。' },
    { role: 'user', content: user },
  ];
}

// 单个属性值消耗的购点点数。
export function attributeCost(value, def) {
  if (def.cost !== 'linear') throw new Error('attr-cost-curve 未实现，请用 linear');
  return value - def.min;
}

// 校验玩家提交的属性：全部维度必须存在且为整数、在域内、总成本不超预算。
export function validateAttributes(attrs, defs, budget) {
  if (!Array.isArray(defs) || !defs.length) return { ok: false, reason: '世界观未声明属性维度' };
  const result = {};
  let spent = 0;
  for (const def of defs) {
    const value = Number(attrs?.[def.id]);
    if (!Number.isInteger(value)) return { ok: false, reason: `属性「${def.label}」必须为整数` };
    if (value < def.min || value > def.max) {
      return { ok: false, reason: `属性「${def.label}」需在 ${def.min}..${def.max}` };
    }
    result[def.id] = value;
    spent += attributeCost(value, def);
  }
  if (spent > budget) return { ok: false, reason: `属性点超出预算（${spent}/${budget}）` };
  return { ok: true, attrs: result, spent, budget };
}

// 生成属性模板：优先 LLM，失败/未配置回退默认模板。source 标识来源。
export async function generateAttributeTemplate({ rawCard, worldview, worldbookEntries = [], chatJson }) {
  if (typeof chatJson === 'function') {
    try {
      const { content } = await chatJson({ messages: buildAttributePrompt(rawCard, worldview, worldbookEntries), temperature: 0.6, timeoutMs: 90000 });
      const template = validateAttributeTemplate(JSON.parse(content));
      return { ...template, source: 'llm' };
    } catch {
      // 调用失败或解析/校验失败，回退默认模板
    }
  }
  return {
    attributes: DEFAULT_ATTRIBUTE_TEMPLATE.attributes.map((def) => ({ ...def })),
    attributePoints: DEFAULT_ATTRIBUTE_TEMPLATE.attributePoints,
    source: 'default',
  };
}
