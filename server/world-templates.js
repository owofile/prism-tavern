// 世界模板（L0）：把房主做好的一套世界地基（世界观文本 + 世界书 + 地图区域 + NPC 档案 + 属性模板）
// 存成可复用模板，下次直接载入，不必重新生成；缺的部分（如属性）才补生成。持久化 data/world-templates.json。
// 不含任何密钥。失败静默降级（读失败视作空）。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { log } from './logger.js';

function newId() {
  return `w_${randomBytes(5).toString('hex')}`;
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

// 从房间 state 提取一份世界模板（房主保存当前世界时调用）。
export function extractWorldTemplate(state, nameOverride = '') {
  const w = state.worldview || {};
  const npcs = Object.values(state.entities || {})
    .filter((e) => e.kind === 'npc')
    .slice(0, 24)
    .map((e) => ({
      name: str(e.name),
      regionId: str(e.regionId),
      story: str(e.story).slice(0, 200),
      memories: (Array.isArray(state.memories?.[e.id]) ? state.memories[e.id] : []).slice(0, 8).map((m) => ({
        category: str(m.category) || '记忆',
        text: str(m.text).slice(0, 300),
        tags: Array.isArray(m.tags) ? m.tags.slice(0, 8).map(String) : [],
      })),
    }));
  const template = {
    id: newId(),
    name: (str(nameOverride) || str(w.name) || '未命名世界').slice(0, 64),
    savedAt: Date.now(),
    card: {
      spec: 'chara_card_v2',
      data: {
        name: str(w.name),
        scenario: str(w.scenario),
        system_prompt: str(w.systemPrompt ?? w.system_prompt),
        goal: str(w.goal),
      },
    },
    worldbook: Array.isArray(w.worldbook) ? w.worldbook.map((e) => ({ ...e })) : [],
    storyline: str(w.storyline).slice(0, 500),
    opening: Array.isArray(w.opening) ? w.opening.map(String).slice(0, 8) : [],
    regions: structuredClone(state.regions || {}),
    startRegion: str(state.startRegion) || null,
    attributes: Array.isArray(w.attributes) ? w.attributes.map((d) => ({ ...d })) : null,
    attributePoints: Number.isFinite(w.attributePoints) ? w.attributePoints : null,
    npcs,
  };
  return template;
}

function validateTemplate(t) {
  if (!t || typeof t !== 'object') throw new Error('template 必须是对象');
  const id = str(t.id) || newId();
  const name = (str(t.name) || '未命名世界').slice(0, 64);
  const card = t.card && typeof t.card === 'object' ? (t.card.data && typeof t.card.data === 'object' ? t.card.data : t.card) : {};
  return {
    id,
    name,
    savedAt: Number.isFinite(t.savedAt) ? t.savedAt : Date.now(),
    card: {
      spec: 'chara_card_v2',
      data: {
        name: str(card.name) || name,
        scenario: str(card.scenario),
        system_prompt: str(card.system_prompt ?? card.systemPrompt),
        goal: str(card.goal),
      },
    },
    worldbook: Array.isArray(t.worldbook) ? t.worldbook.slice(0, 64) : [],
    storyline: str(t.storyline).slice(0, 500),
    opening: Array.isArray(t.opening) ? t.opening.map(String).slice(0, 8) : [],
    regions: t.regions && typeof t.regions === 'object' ? t.regions : {},
    startRegion: str(t.startRegion) || null,
    attributes: Array.isArray(t.attributes) ? t.attributes.slice(0, 8) : null,
    attributePoints: Number.isFinite(t.attributePoints) ? t.attributePoints : null,
    npcs: Array.isArray(t.npcs) ? t.npcs.slice(0, 24) : [],
  };
}

export function createWorldTemplates({ dataDir = null, max = 50 } = {}) {
  const file = dataDir ? resolve(dataDir, 'world-templates.json') : null;
  let items = [];

  function load() {
    if (!file || !existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) items = saved.map(validateTemplate);
      log.info('world', `已加载世界模板 ${items.length} 个`);
    } catch (error) {
      log.warn('world', `世界模板读取失败 ${file}: ${error?.message ?? error}`);
      items = [];
    }
  }

  function persist() {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(items, null, 2), { mode: 0o600 });
    } catch (error) {
      log.warn('world', `世界模板写入失败 ${file}: ${error?.message ?? error}`);
    }
  }

  // 列表（脱敏：不含 worldbook/npcs 全文，仅统计，供选择）
  function list() {
    return items
      .slice()
      .sort((a, b) => b.savedAt - a.savedAt)
      .map((t) => ({
        id: t.id,
        name: t.name,
        scenario: (t.card.data?.scenario ?? t.card.scenario ?? '').slice(0, 120),
        savedAt: t.savedAt,
        hasAttributes: Boolean(t.attributes?.length),
        attributePoints: t.attributePoints ?? null,
        worldbookCount: t.worldbook.length,
        npcCount: t.npcs.length,
        regionCount: Object.keys(t.regions || {}).length,
      }));
  }

  function get(id) {
    return items.find((t) => t.id === id) ?? null;
  }

  function save(state, name) {
    const template = validateTemplate(extractWorldTemplate(state, name));
    items = items.filter((t) => t.id !== template.id);
    items.push(template);
    while (items.length > max) {
      // 淘汰最旧（savedAt 最小）
      let oldest = 0;
      for (let i = 1; i < items.length; i += 1) if (items[i].savedAt < items[oldest].savedAt) oldest = i;
      items.splice(oldest, 1);
    }
    persist();
    return template;
  }

  function remove(id) {
    const before = items.length;
    items = items.filter((t) => t.id !== id);
    if (items.length !== before) persist();
    return items.length !== before;
  }

  load();
  return { list, get, save, remove };
}
