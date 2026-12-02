// 世界书条目标准化与激活（L0）。对应 DOMAIN-MODEL 9.1。
import { estimateTokens } from './tokens.js';

function str(value) {
  return typeof value === 'string' ? value : '';
}

function strArr(value) {
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string').slice(0, 64);
  return typeof value === 'string' ? [value] : [];
}

// 图片地址白名单（DOC-16）：仅 http/https 与站点内相对路径。
// 拒绝 javascript:/data:/协议相对 //host 等，防 XSS 与外链隐私。
function safeImage(value) {
  const v = str(value).trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v.slice(0, 512);
  if (v.startsWith('/') && !v.startsWith('//')) return v.slice(0, 512);
  // 站内相对路径：首字符不得是 /（排除协议相对 //host），且不含 // 与空白。
  if (/^[\w.-][\w./-]*$/.test(v) && !v.includes('//') && v.length <= 200) return v;
  return '';
}

export function standardizeEntries(book) {
  if (!book || !Array.isArray(book.entries)) return [];
  const normalized = book.entries.map((entry, index) => normalizeEntry(entry, index)).filter(Boolean);
  // 按 id 合并重复条目：模型分批生成时可能给出同一 id（不同批的同类条目），
  // 若不去重，同一内容会重复注入上下文、白占预算。正文取更长的，关键词与区域取并集。
  const byId = new Map();
  for (const entry of normalized) {
    const cur = byId.get(entry.id);
    if (!cur) {
      byId.set(entry.id, entry);
      continue;
    }
    // 正文取更长的（信息更全）；关键词/区域/蓝灯取并集，避免合并时丢触发词。
    const longer = cur.content.length >= entry.content.length ? cur : entry;
    byId.set(entry.id, {
      ...longer,
      keys: union(cur.keys, entry.keys),
      regionIds: union(cur.regionIds, entry.regionIds),
      constant: Boolean(cur.constant) || Boolean(entry.constant),
    });
  }
  return [...byId.values()];
}

function union(a, b) {
  return [...new Set([...(a ?? []), ...(b ?? [])].map((s) => String(s).trim()).filter(Boolean))];
}

function normalizeEntry(entry, index) {
  if (!entry || typeof entry !== 'object') return null;
  const keys = strArr(entry.keys ?? entry.key);
  const secondaryKeys = strArr(entry.secondary_keys ?? entry.secondaryKeys);
  const content = str(entry.content);
  if (!content && !keys.length) return null;

  const insertionOrder = Number(entry.insertion_order ?? entry.insertionOrder ?? index * 10);
  const priority = Number(entry.priority ?? entry.priority ?? 0);

  const layer = ['public', 'known', 'secret'].includes(entry.layer) ? entry.layer : 'public';
  return {
    id: String(entry.id ?? `wb_${index}`),
    keys,
    secondaryKeys,
    content,
    enabled: entry.enabled !== false,
    constant: Boolean(entry.constant),
    selective: entry.selective !== false,
    caseSensitive: Boolean(entry.case_sensitive ?? entry.caseSensitive),
    insertionOrder: Number.isFinite(insertionOrder) ? insertionOrder : index * 10,
    priority: Number.isFinite(priority) ? priority : 0,
    position: typeof entry.position === 'string' ? entry.position : 'before_char',
    // 世界书丰富化：分类（总纲/区域/势力/npc/物品/规则/历史/生物）+ 资讯分层（public/known/secret）。
    category: str(entry.category).toLowerCase() || '总纲',
    layer,
    // 区域法则（DOC-15）：绑定区域 id，玩家当前区域命中即强制激活，无需关键词。
    regionIds: strArr(entry.region_ids ?? entry.regionIds).map((s) => s.trim()).filter(Boolean).slice(0, 8),
    // 关键词图片（DOC-16）：命中关键词可点击查看立绘/图鉴。仅允许 http/https 与站点内相对路径。
    image: safeImage(entry.image ?? entry.img),
  };
}

function matchKey(key, entry, haystack, lowerHaystack) {
  const k = String(key ?? '').trim();
  if (!k) return false;
  return entry.caseSensitive ? haystack.includes(k) : lowerHaystack.includes(k.toLowerCase());
}

// 激活规则见 DOMAIN-MODEL 9.1；预算裁剪在排序后执行。
// includeSecret：GM 私藏（layer=secret）条目默认不注入玩家上下文，仅房主视角（includeSecret=true）可见。
// currentRegionId（DOC-15 区域法则）：观看者当前区域 ∈ 条目 regionIds 时【强制激活】，不受关键词限制，
// 且先占预算——保证玩家下潜到某层时，该层的法则不会被通用条目挤掉。
export function selectActiveEntries(entries, { text = '', budgetTokens = 400, includeSecret = false, currentRegionId = null } = {}) {
  const haystack = String(text);
  const lower = haystack.toLowerCase();
  const regionId = String(currentRegionId ?? '').trim();
  const regionRules = [];
  const active = [];

  for (const entry of entries) {
    if (!entry.enabled) continue;
    // 纯图片条目（DOC-16）只有 image 无正文，注入叙事上下文没有意义，只供前端关键词高亮用。
    if (!String(entry.content ?? '').trim()) continue;
    if (entry.layer === 'secret' && !includeSecret) continue;
    if (regionId && Array.isArray(entry.regionIds) && entry.regionIds.includes(regionId)) {
      regionRules.push(entry);
      continue;
    }
    if (!entry.constant) {
      if (!entry.keys.length) continue;
      const primary = entry.keys.some((key) => matchKey(key, entry, haystack, lower));
      if (!primary) continue;
      if (entry.secondaryKeys.length) {
        const secondary = entry.secondaryKeys.some((key) => matchKey(key, entry, haystack, lower));
        if (!secondary) continue;
      }
    }
    active.push(entry);
  }

  const sort = (a, b) => b.priority - a.priority || a.insertionOrder - b.insertionOrder || a.id.localeCompare(b.id);
  const picked = [];
  let used = 0;
  const push = (entry) => {
    const cost = estimateTokens(entry.content);
    if (cost > budgetTokens || used + cost > budgetTokens) return;
    picked.push(entry);
    used += cost;
  };
  // 区域法则先占预算，再补普通条目（预算不足时优先保住当前区域的法则）。
  for (const entry of [...regionRules].sort(sort)) push(entry);
  for (const entry of [...active].sort(sort)) push(entry);

  return { entries: picked, tokens: used, skipped: regionRules.length + active.length - picked.length };
}

// 记忆召回（丰富化）：检测文本提及实体（NPC/角色）→ 聚合其 story + 记忆档案（按 tags 命中），预算裁剪。
// 触发源：本 beat 事件叙事 + 动作意图 + 同区域可见实体名。命中即注入"人物记忆"槽位。
export function selectMemoriesForEntities({ entities = {}, memories = {}, text = '', budgetTokens = 300 } = {}) {
  const haystack = String(text);
  const lower = haystack.toLowerCase();
  const picked = [];
  let used = 0;
  for (const entity of Object.values(entities)) {
    if (!entity || !entity.name) continue;
    if (entity.kind !== 'npc' && entity.kind !== 'character') continue; // 仅 NPC/角色有记忆档案
    const nameHit = lower.includes(entity.name.toLowerCase());
    const idHit = lower.includes(String(entity.id).toLowerCase());
    if (!nameHit && !idHit) continue;

    const story = entity.story ?? '';
    if (story) {
      const line = `${entity.name}：${story}`;
      const cost = estimateTokens(line);
      if (cost <= budgetTokens - used) {
        picked.push(line);
        used += cost;
      }
    }
    const items = memories?.[entity.id] ?? [];
    for (const mem of items) {
      const tags = Array.isArray(mem.tags) ? mem.tags : [];
      const tagHit = tags.some((tag) => lower.includes(String(tag).toLowerCase()));
      if (!tagHit) continue;
      const line = `${entity.name}·${mem.category ?? '记忆'}：${mem.text}`;
      const cost = estimateTokens(line);
      if (cost > budgetTokens - used) break;
      picked.push(line);
      used += cost;
    }
    if (used >= budgetTokens) break;
  }
  return { lines: picked, tokens: used };
}
