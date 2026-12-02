// 世界观卡（L0）：复用 normalizeCard 得到标准化卡。
// 属性维度与购点预算不属于卡内声明——由 LLM 按世界观动态生成（attributes.js），
// 此处只承载设定文本（name/scenario/system_prompt/goal），attributes/attributePoints 初始为空。
import { normalizeCard } from './cards.js';

// 从原始卡提取 goal：v2/v3 在 data.goal，v1 在 goal。normalizeCard 的白名单不含 goal，
// 若不在此单独保住，story 的目标会静默丢失，context.js 的「目标=…」注入永远为空。
function extractGoal(raw) {
  if (!raw || typeof raw !== 'object') return '';
  const data = raw.data && typeof raw.data === 'object' ? raw.data : null;
  const g = data?.goal ?? raw.goal;
  return typeof g === 'string' ? g : '';
}

// 标准化世界观卡：card 为标准卡；attributes/attributePoints 由 generateAttributeTemplate 生成后填充。
// worldbook/storyline 为房间级世界书与主线钩子（随快照持久化，房主可编辑）。
export function normalizeWorldview(rawCard) {
  const card = normalizeCard(rawCard);
  return {
    ...card,
    goal: extractGoal(rawCard) || (typeof card.goal === 'string' ? card.goal : ''),
    attributes: null,
    attributePoints: null,
    worldbook: null,
    storyline: '',
  };
}

// 世界观摘要（下发给客户端，不下发完整卡；worldbook 只给条目数/分类，完整条目走 worldbook.get）。
export function worldviewSummary(worldview) {
  if (!worldview) return null;
  const book = Array.isArray(worldview.worldbook) ? worldview.worldbook : [];
  const counts = {};
  for (const entry of book) counts[entry.category] = (counts[entry.category] ?? 0) + 1;
  return {
    name: worldview.name,
    scenario: worldview.scenario,
    goal: worldview.goal ?? '',
    storyline: worldview.storyline ?? '',
    attributePoints: worldview.attributePoints,
    attributes: (worldview.attributes ?? []).map((def) => ({ ...def })),
    worldbook: { total: book.length, counts },
    // 关键词图片映射（DOC-16）：只含有图且非 secret 的条目，供全员做"点击文字看立绘"。
    art: book
      .filter((entry) => entry.image && entry.layer !== 'secret' && Array.isArray(entry.keys) && entry.keys.length)
      .slice(0, 64)
      .map((entry) => ({
        keys: entry.keys.slice(0, 8).map((k) => String(k)),
        image: entry.image,
        label: String(entry.keys[0] ?? entry.id ?? ''),
      })),
  };
}
