// AI 世界书生成器（L0）：房主输入文本 → 按专业规范生成完整世界书。
// 规范依据（检索整理）：
//  - SillyTavern 世界书：条目/关键词/激活策略(蓝灯constant/绿灯normal)/插入位置/扫描深度；少而准胜过多而乱。
//  - TRPG 备团法（LitMemo）：骨架+原则（别铺铁轨）、公开/PC已知/GM私藏三层分层、NPC记动机+关系+接车卡钩子。
// 输出契约：合法 JSON（name/scenario/systemPrompt/goal/storyline/entries/npcs），可被 validateGeneratedWorldbook 校验。
import { standardizeEntries } from './worldbook.js';

// 专业规定：世界书条目不得低于该值（用户明确要求"不能低于多少"）。
export const WORLDBOOK_MIN_ENTRIES = 12;

// 分类覆盖要求：每类至少 min 条，保证设定完整、可玩（玩家乱跑也接得住）。
export const WORLDBOOK_CATEGORY_REQUIREMENTS = [
  { category: '总纲', min: 1, note: '世界"宪法"，蓝灯 constant，永远生效' },
  { category: '区域', min: 2, note: '关键地点/地理' },
  { category: '势力', min: 1, note: '组织及其运作原则' },
  { category: 'npc', min: 3, note: '重要 NPC：动机+关系+背景（接车卡钩子）' },
  { category: '物品', min: 1, note: '关键道具/资源' },
  { category: '规则', min: 1, note: '力量体系/斗法/修炼/境界规则' },
  { category: '历史', min: 1, note: '背景故事/传说' },
];

export function buildWorldbookPrompt(text) {
  const trunc = (s, n = 2000) => (s ? String(s).slice(0, n) : '');
  const categoryLines = WORLDBOOK_CATEGORY_REQUIREMENTS.map((c) => `  - ${c.category}：至少 ${c.min} 条（${c.note}）`).join('\n');
  const user = [
    `【房主描述】${trunc(text)}`,
    '',
    '你是资深 TRPG 世界构建师（GM/DM）。请根据上面的描述，按以下专业规范，生成一套【可玩】的完整世界书。',
    '规范要求：',
    '- 总条目数不得少于 ' + WORLDBOOK_MIN_ENTRIES + ' 条（硬性规定）。',
    '- 分类必须齐全（每类至少达到下列最低数）：',
    categoryLines,
    '- 若题材含修炼/修仙/境界体系，必须生成一条「境界」规则条目（如 练气/筑基/金丹/元婴/化神…），',
    '  并说明每个境界带来的能力/生命层次提升；境界体系要与力量体系条目呼应。',
    '- 条目内容每条 80~200 字，精炼可查；少而准，胜过多而乱（**宁短勿冗**，输出过长会超时失败）。',
    '- 关键词 keys 覆盖该条目的所有常见叫法（含别名/俗称），确保触发不漏。',
    '- 资讯分层 layer：public（人尽皆知）/ known（PC 调查后可知）/ secret（GM 私藏真相/伏笔，只房主可见）。',
    '  至少 1 条 secret（作为隐藏真相/伏笔），其余 public/known 分布合理。',
    '- 每个重要 NPC 给 story（一句话简介）+ memories（2~3 条记忆片段：category/text/tags），供叙事召回。',
    '',
    '输出契约（只输出一个合法 JSON 对象；不要 markdown 代码块、不要额外文字、不要注释）：',
    '{',
    '  "name": "世界名",',
    '  "scenario": "总纲（2~4 句）",',
    '  "systemPrompt": "说书人 GM 规则一句话",',
    '  "goal": "玩家主线目标",',
    '  "storyline": "主线钩子：冲突/三股势力/待解之谜",',
    '  "entries": [',
    '    { "id": "wb_xxx", "category": "总纲|区域|势力|npc|物品|规则|历史", "keys": ["关键词1","别名2"], "content": "条目内容", "constant": true/false, "priority": 0..9999, "layer": "public|known|secret" }',
    '  ],',
    '  "npcs": [',
    '    { "name": "NPC名", "regionId": "区域id", "story": "一句话简介", "memories": [{"category":"初见|过往|恩怨","text":"记忆片段","tags":["关键词"]}] }',
    '  ],',
    '  "regions": [',
    '    { "id": "小写区id", "name": "贴合世界观的地名", "connectsTo": ["相邻区id"], "desc": "初到此地能看到/听到/感到什么（1~2句）" }',
    '  ],',
    '  "startRegion": "玩家初到所在区域的 id",',
    '}',
    '',
    '约束：',
    '- entries 每条必须含 id（wb_ 前缀）/category/keys(≥1)/content(100~300字)/layer；constant 仅总纲可为 true（蓝灯）。',
    '- 总条目 ≥ ' + WORLDBOOK_MIN_ENTRIES + '，且每个分类达到最低数；npcs ≥ 3。',
    '- regions 必须是 3~10 个**完全贴合这个世界**的连通地点，id 用小写字母/数字/下划线。',
    '  垂直/分层型世界（深渊/塔/地牢/地下城/层峦）**逐层各一**：从最顶层到最深层，玩家由上层往下探险，',
    '  每一层都要能独立承载"该层的法则"（地貌、生物、危险、势力）。',
    '  地名要用世界里的真实称呼（例：仙侠→山门/藏经阁/丹房/后山禁地；井底→井底淤泥/湿滑岩壁/暗河/穹顶裂隙；赛博→霓虹街/义体诊所/数据坟场），',
    '  **严禁使用与本世界无关的通用名（如酒馆大厅/后巷/地窖）**，因为这张地图就是玩家眼中这个世界的样子。',
    '- 每个 region 的 connectsTo 引用已定义的 region id，让相邻层级两两相连，形成**可上下探索**的地图。',
    '- startRegion 必须是 regions 之一，且是玩家开场所在的**最顶层**区域（地面/入口/最浅层），由浅入深逐层下探。',
    '- npcs 的 regionId 必须是 regions 中已定义的 id（NPC 各归其位，不要都堆在起始区）。',
    '- 不要输出 id 重复、不要输出与分类不符的内容、不要输出超出规范的条目。',
  ].join('\n');
  return [
    {
      role: 'system',
      content: '你是一位资深 TRPG 世界构建师，精通世界书（Lorebook）编写与跑团备团法。你只输出合法 JSON，不输出任何其他内容。',
    },
    { role: 'user', content: user },
  ];
}

// 区域 id 规范化：小写 + 仅字母数字下划线。
function regionId(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, 24);
}

// 解析模型给的 regions + startRegion -> { regions: {id:{id,name,connectsTo,desc}}, startRegion }
// 容错：id 非法/重复丢弃；connectsTo 只保留已定义且非自环；startRegion 兜底为首个。无有效区域时返回空由调用方兜底。
export function normalizeRegions(rawRegions, rawStart) {
  const list = Array.isArray(rawRegions) ? rawRegions : [];
  const regions = {};
  for (const r of list) {
    const id = regionId(r?.id);
    if (!id || regions[id]) continue;
    regions[id] = {
      id,
      name: String(r?.name ?? '').trim().slice(0, 24) || id,
      desc: String(r?.desc ?? '').trim().slice(0, 300),
      connectsTo: Array.isArray(r?.connectsTo) ? r.connectsTo.map(regionId).filter(Boolean) : [],
    };
  }
  const ids = Object.keys(regions);
  // 二次过滤连接（只能连到已存在区域，去自环，双向补全）
  for (const id of ids) {
    const uniq = new Set();
    for (const to of regions[id].connectsTo) {
      if (to !== id && regions[to]) {
        uniq.add(to);
        regions[to].connectsTo.push(id); // 世界连通是双向的
      }
    }
    regions[id].connectsTo = [...new Set(uniq)];
  }
  // 孤立区域（无连接且非唯一）挂到 start，保证地图可探索
  const startId = regions[regionId(rawStart)] ? regionId(rawStart) : ids[0] ?? null;
  if (startId) {
    for (const id of ids) {
      if (id !== startId && regions[id].connectsTo.length === 0) {
        regions[id].connectsTo.push(startId);
        regions[startId].connectsTo.push(id);
        regions[startId].connectsTo = [...new Set(regions[startId].connectsTo)];
      }
    }
  }
  return { regions, startRegion: startId };
}

// 校验并标准化生成结果。抛错即生成失败（由调用方决定是否降级）。
export function validateGeneratedWorldbook(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('生成结果为空');
  const name = String(raw.name ?? '').trim();
  const scenario = String(raw.scenario ?? '').trim();
  if (!name || !scenario) throw new Error('缺少 name 或 scenario');

  const entries = standardizeEntries({ entries: raw.entries ?? [] });
  if (entries.length < WORLDBOOK_MIN_ENTRIES) {
    throw new Error(`世界书条目不足：${entries.length}/${WORLDBOOK_MIN_ENTRIES}（规范要求 ≥${WORLDBOOK_MIN_ENTRIES}）`);
  }
  // 分类覆盖校验：每条需带 category；缺失按 keys 近似归类（用 keys[0] 匹配 category 名）。
  const categoryOf = (entry) => String(entry.category ?? '').trim().toLowerCase();
  for (const req of WORLDBOOK_CATEGORY_REQUIREMENTS) {
    const count = entries.filter((entry) => categoryOf(entry) === req.category).length;
    if (count < req.min) {
      throw new Error(`分类「${req.category}」不足：${count}/${req.min}`);
    }
  }

  const npcs = (Array.isArray(raw.npcs) ? raw.npcs : []).slice(0, 16);
  const storyline = String(raw.storyline ?? '').trim().slice(0, 500);

  const { regions, startRegion } = normalizeRegions(raw.regions, raw.startRegion);

  return {
    name: name.slice(0, 64),
    scenario: scenario.slice(0, 1200),
    systemPrompt: String(raw.systemPrompt ?? '').trim().slice(0, 800),
    goal: String(raw.goal ?? '').trim().slice(0, 500),
    storyline,
    entries,
    npcs,
    regions,
    startRegion,
  };
}

// 生成世界书：调用 narrator LLM；解析/校验失败抛错，由调用方降级默认模板。
// 世界书 JSON 体量大（12+ 条），单次大输出在慢模型（如 deepseek-flash）上会撞 90s 超时
// （live31 实测 >90000ms）。故拆成两阶段：骨架（世界身份+地图+NPC）一次小调用，
// 条目按分类分 2 批并行小调用——每批输出小、均远低于超时，且能报进度。
// 签名与返回结构保持不变（validateGeneratedWorldbook 的 shape），调用方无感。
export async function generateWorldbook({ chatJson, text, timeoutMs = 120000, skeletonTimeoutMs = 180000, onProgress }) {
  if (typeof chatJson !== 'function') throw new Error('llm-not-configured');
  const progress = onProgress || (() => {});
  const call = async (messages, hint, timeout) => {
    const { content } = await chatJson({ messages, temperature: 0.7, timeoutMs: timeout });
    return JSON.parse(content);
  };

  // 阶段 1：骨架（世界身份 + 地图 + NPC）。信息量与输出最大（大地图逐层各一 + 多位 NPC 带记忆），
  // 用独立更长的超时；串行阶段失败重试一次（网络抖动/瞬时慢响应可救），仍失败才抛错。
  progress('skeleton');
  let skel = null;
  for (let attempt = 0; attempt < 2 && !skel; attempt += 1) {
    try {
      skel = await call(buildSkeletonPrompt(text), 'skeleton', skeletonTimeoutMs);
    } catch (error) {
      if (attempt) throw error;
      progress('skeleton-retry');
    }
  }
  const skeleton = {
    name: String(skel.name ?? '').trim().slice(0, 64),
    scenario: String(skel.scenario ?? '').trim().slice(0, 1200),
    systemPrompt: String(skel.systemPrompt ?? '').trim().slice(0, 800),
    goal: String(skel.goal ?? '').trim().slice(0, 500),
    storyline: String(skel.storyline ?? '').trim().slice(0, 500),
    regions: skel.regions ?? [],
    startRegion: skel.startRegion,
    npcs: Array.isArray(skel.npcs) ? skel.npcs.slice(0, 16) : [],
  };

  // 阶段 2：条目按主题分批。关键设计（DOC-15，经 live 实测调整）：
  // 【批 1 = 核心世界书】覆盖全部硬性分类（总纲/区域/势力/历史/规则/npc/物品），
  // 即使后续扩展批全部失败，世界书依然完整可玩（满足 WORLDBOOK_MIN_ENTRIES 与分类下限）。
  // 批 2~4 = 扩展（区域法则 / NPC 与生物 / 遗物与深层），只做加法，不承担硬性下限。
  const batches = [
    { categories: [{ category: '总纲', min: 1 }, { category: '区域', min: 2 }, { category: '势力', min: 1 }, { category: '历史', min: 1 }, { category: '规则', min: 1 }, { category: 'npc', min: 3 }, { category: '物品', min: 1 }], target: 12, hint: '本批是【核心世界书】，必须覆盖全部硬性分类；含至少 1 条 secret；区域/规则条目绑定 regionIds' },
    { categories: [{ category: '区域', min: 3 }, { category: '规则', min: 2 }], target: 5, hint: '区域条目按层写该层法则与危险，并绑定 regionIds' },
    { categories: [{ category: 'npc', min: 3 }, { category: '生物', min: 2 }], target: 5, hint: 'npc 条目引用骨架里的真实 NPC 名；生物条目按区域绑 regionIds' },
    { categories: [{ category: '物品', min: 3 }, { category: '生物', min: 1 }, { category: '历史', min: 1 }], target: 5, hint: '含至少 1 条 secret（深层真相）' },
  ];
  progress('entries');
  // 条目批次【串行】执行：实测该模型网关是低并发/串行处理——4 路并发会让每批都被拖到超时
  // （live 实测 4 并发全部 90s 超时），串行则每批稳定完成。
  const entries = [];
  let failedBatches = [];
  for (let idx = 0; idx < batches.length; idx += 1) {
    progress(`entries#${idx + 1}`);
    try {
      const value = await call(buildEntriesPrompt(skeleton, batches[idx]), `entries#${idx + 1}`, timeoutMs);
      if (value && Array.isArray(value.entries)) entries.push(...value.entries);
      else failedBatches.push(idx);
    } catch {
      failedBatches.push(idx);
    }
  }
  // 失败批次顺序重试（最多 2 轮）；仍失败则该批放弃，合并后分类/条目不足会由
  // validateGeneratedWorldbook 抛错，调用方走默认世界书降级。
  for (let round = 1; round <= 2 && failedBatches.length; round += 1) {
    const stillFailed = [];
    for (const idx of failedBatches) {
      progress(`entries-retry#${round}#${idx + 1}`);
      try {
        const retry = await call(buildEntriesPrompt(skeleton, batches[idx]), `entries-retry#${round}#${idx + 1}`, timeoutMs);
        if (retry && Array.isArray(retry.entries)) entries.push(...retry.entries);
        else stillFailed.push(idx);
      } catch {
        stillFailed.push(idx);
      }
    }
    failedBatches = stillFailed;
  }

  // 合并去重 + 校验（保持既有返回 shape 与失败降级语义）。
  return validateGeneratedWorldbook({
    name: skeleton.name,
    scenario: skeleton.scenario,
    systemPrompt: skeleton.systemPrompt,
    goal: skeleton.goal,
    storyline: skeleton.storyline,
    regions: skeleton.regions,
    startRegion: skeleton.startRegion,
    npcs: skeleton.npcs,
    entries,
  });
}

// 骨架 prompt：世界身份 + 地图 + NPC（不含条目，条目单独小批量生成）。
export function buildSkeletonPrompt(text) {
  const trunc = (s, n = 2000) => (s ? String(s).slice(0, n) : '');
  const user = [
    `【房主描述】${trunc(text)}`,
    '',
    '你是资深 TRPG 世界构建师（GM/DM）。请根据上面的描述，构建这个世界的【骨架】——只输出世界身份、地图与重要 NPC，不要写世界书条目（条目单独生成）。',
    '输出契约（只输出一个合法 JSON 对象；不要 markdown 代码块、不要额外文字）：',
    '{',
    '  "name": "世界名",',
    '  "scenario": "总纲（2~4 句）",',
    '  "systemPrompt": "说书人 GM 规则一句话",',
    '  "goal": "玩家主线目标",',
    '  "storyline": "主线钩子：冲突/三股势力/待解之谜",',
    '  "regions": [',
    '    { "id": "小写区id", "name": "贴合世界观的地名", "connectsTo": ["相邻区id"], "desc": "初到此地能看到/听到/感到什么（1~2句）" }',
    '  ],',
    '  "startRegion": "玩家初到所在区域的 id",',
    '  "npcs": [',
    '    { "name": "NPC名", "regionId": "区域id", "story": "一句话简介", "memories": [{"category":"初见|过往|恩怨","text":"记忆片段","tags":["关键词"]}] }',
    '  ]',
    '}',
    '',
    '约束：',
    '- regions 必须是 3~10 个**完全贴合这个世界**的连通地点，id 用小写字母/数字/下划线。',
    '  垂直/分层型世界（深渊/塔/地牢/地下城/层峦）**逐层各一**：从最顶层到最深层，玩家由上层往下探险，',
    '  每一层都要能独立承载"该层的法则"（地貌、生物、危险、势力）。',
    '  地名要用世界里的真实称呼（例：仙侠→山门/藏经阁/丹房/后山禁地；井底→井底淤泥/湿滑岩壁/暗河/穹顶裂隙；赛博→霓虹街/义体诊所/数据坟场），',
    '  **严禁使用与本世界无关的通用名（如酒馆大厅/后巷/地窖）**，因为这张地图就是玩家眼中这个世界的样子。',
    '- 每个 region 的 connectsTo 引用已定义的 region id，让相邻层级两两相连，形成**可上下探索**的地图。',
    '- startRegion 必须是 regions 之一，且是玩家开场所在的**最顶层**区域（地面/入口/最浅层），由浅入深逐层下探。',
    '- npcs 必须 ≥ 3，regionId 必须是 regions 中已定义的 id（NPC 各归其位，不要都堆在起始区）。',
    '- 每个重要 NPC 给 story（一句话简介）+ memories（2~3 条记忆片段：category/text/tags），供叙事召回。',
  ].join('\n');
  return [
    {
      role: 'system',
      content: '你是一位资深 TRPG 世界构建师，精通世界书（Lorebook）编写与跑团备团法。你只输出合法 JSON，不输出任何其他内容。',
    },
    { role: 'user', content: user },
  ];
}

// 条目 prompt：为指定分类生成一批世界书条目（小输出，避免单次超时）。
// 附带区域 id 清单，让模型给条目绑定 regionIds（DOC-15 区域法则：下潜换区自动激活该层法则）。
export function buildEntriesPrompt(skeleton, batch) {
  const catLines = batch.categories.map((c) => `  - ${c.category}：至少 ${c.min} 条`).join('\n');
  const npcNames = (skeleton.npcs || []).map((n) => n.name).filter(Boolean).join('、') || '（由你按骨架定义）';
  const regionList = Array.isArray(skeleton.regions)
    ? skeleton.regions
    : Object.values(skeleton.regions ?? {});
  const regionLines = regionList.map((r) => `  - ${r.id}：${r.name ?? ''}`).join('\n') || '  （骨架未给区域）';
  const user = [
    `世界：${skeleton.name || '本世界'}${skeleton.scenario ? `（${String(skeleton.scenario).slice(0, 80)}…）` : ''}`,
    `已有关键 NPC：${npcNames}`,
    '',
    '你是资深 TRPG 世界构建师。请为【本世界】生成一批世界书条目，只输出 JSON，不要其他内容。',
    '条目规范：',
    `- 覆盖分类与最低数：\n${catLines}`,
    `- 本批共至少 ${batch.target} 条${batch.hint ? `；${batch.hint}` : ''}。`,
    '- 条目内容每条 80~200 字，精炼可查；少而准，胜过多而乱（**宁短勿冗**，输出过长会超时失败）。',
    '- 关键词 keys 覆盖该条目的所有常见叫法（含别名/俗称），确保触发不漏。',
    '- 资讯分层 layer：public（人尽皆知）/ known（PC 调查后可知）/ secret（GM 私藏真相/伏笔，只房主可见）。',
    '- constant 仅总纲可为 true（蓝灯，永远生效）。',
    '- 分类与内容要贴合上面给的世界与 NPC（写 npc 条目时引用骨架里的真实 NPC 名）。',
    '',
    '★ 区域法则 regionIds（重要）：条目若能确定所属区域，必须给 "regionIds": ["区域id"]（可多个）。',
    '玩家移动/下潜进入该区域时，该条目会自动激活并注入叙事上下文，AI 据此描写该地区的法则与遭遇。',
    '通用条目（总纲/跨区规则）不要给 regionIds。可用区域 id：',
    regionLines,
    '- 生物条目（怪物/生态/危害）必须绑定所在区域的 regionIds，写清外形、行为、危险度、弱点。',
    '',
    '输出契约（只输出一个合法 JSON 对象）：',
    '{ "entries": [',
    '  { "id": "wb_xxx", "category": "总纲|区域|势力|npc|物品|规则|历史|生物", "keys": ["关键词1","别名2"], "regionIds": ["区域id"], "content": "条目内容", "constant": true/false, "priority": 0..9999, "layer": "public|known|secret" }',
    '] }',
    '（regionIds 为可选字段；跨区通用条目省略该字段。）',
  ].join('\n');
  return [
    {
      role: 'system',
      content: '你是一位资深 TRPG 世界构建师，精通世界书（Lorebook）编写与跑团备团法。你只输出合法 JSON，不输出任何其他内容。',
    },
    { role: 'user', content: user },
  ];
}
