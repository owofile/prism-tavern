// 运行时涌现（L0）：narrator 在裁决中可请求扩展世界（新区域/NPC/关系），本模块做**强校验 + 安全落地**。
// 独立于 patch 通道（patch 只能改已存在实体，锁死 /regions）；emerge 是不可信模型输出，全程校验、限额、只增不删。
// 一致性优先：新区域必须接回已有地图；NPC 必须落在存在区域；数量有上限，防失控/注入。
import { createEntity } from './state.js';

const REGION_ID = /^[a-z0-9_]{1,32}$/;
const MAX_REGIONS = 3; // 每个 beat 最多新增区域
const MAX_ENTITIES = 4; // 每个 beat 最多新增实体
const MAX_RELATIONS = 6;
const MAX_TOTAL_REGIONS = 24;
const MAX_TOTAL_ENTITIES = 48;

function cleanRegionId(raw) {
  return String(raw ?? '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 32);
}

// 校验 + 归一 emerge 请求（不写 state）。返回 { regions, entities, relations, notes }，字段均已净化。
export function validateEmerge(raw, state) {
  const notes = [];
  const out = { regions: [], entities: [], relations: [] };
  if (!raw || typeof raw !== 'object') return { ...out, notes };

  // 1. 新区域：接回已有地图（至少 connectsTo 含一个现存区域），id 合法不冲突，总量受控
  const incomingRegions = Array.isArray(raw.regions) ? raw.regions : [];
  for (const r of incomingRegions.slice(0, MAX_REGIONS)) {
    const id = cleanRegionId(r?.id);
    if (!id) continue;
    if (state.regions[id]) {
      notes.push(`区域 ${id} 已存在，跳过`);
      continue;
    }
    if (Object.keys(state.regions).length + out.regions.length >= MAX_TOTAL_REGIONS) {
      notes.push('区域总数达上限，忽略新增');
      break;
    }
    const connectsTo = (Array.isArray(r?.connectsTo) ? r.connectsTo : [])
      .map(cleanRegionId)
      .filter((c) => (state.regions[c] || out.regions.some((n) => n.id === c)) && c !== id);
    if (!connectsTo.length) {
      // 断链的新区域会造成"地图孤岛"，拒绝（除非它就是起点且无其他区域——一般不至于）
      notes.push(`新区域 ${id} 无有效连接，拒绝（需接回已有地图）`);
      continue;
    }
    out.regions.push({
      id,
      name: String(r?.name ?? id).trim().slice(0, 24) || id,
      desc: String(r?.desc ?? '').trim().slice(0, 200),
      connectsTo,
    });
  }

  // 2. 新实体（NPC/物品）：必须落在现存或本批新增区域
  const incomingEntities = Array.isArray(raw.entities) ? raw.entities : [];
  const availableRegions = new Set([...Object.keys(state.regions), ...out.regions.map((r) => r.id)]);
  for (const e of incomingEntities.slice(0, MAX_ENTITIES)) {
    const kind = ['npc', 'item'].includes(e?.kind) ? e.kind : 'npc';
    const name = String(e?.name ?? '').trim().slice(0, 24);
    if (!name) continue;
    if (Object.keys(state.entities).length + out.entities.length >= MAX_TOTAL_ENTITIES) {
      notes.push('实体总数达上限，忽略新增');
      break;
    }
    const regionId = cleanRegionId(e?.regionId);
    if (!availableRegions.has(regionId)) {
      notes.push(`实体「${name}」区域 ${regionId || '?'} 不存在，落到起始区`);
    }
    out.entities.push({
      name,
      kind,
      regionId: availableRegions.has(regionId) ? regionId : state.startRegion,
      story: String(e?.story ?? '').trim().slice(0, 200),
      secret: Boolean(e?.secret),
      memories: (Array.isArray(e?.memories) ? e.memories : []).slice(0, 6).map((m) => ({
        category: String(m?.category ?? '记忆').slice(0, 24),
        text: String(m?.text ?? '').slice(0, 300),
        tags: Array.isArray(m?.tags) ? m.tags.slice(0, 8).map(String) : [],
      })),
    });
  }

  // 3. 关系：端点用【名字】（玩家名 / 已有 NPC 名 / 本批新涌现 NPC 名），applyEmerge 再解析成内部 id
  const incomingRelations = Array.isArray(raw.relations) ? raw.relations : [];
  for (const rel of incomingRelations.slice(0, MAX_RELATIONS)) {
    const a = String(rel?.a ?? '').trim().slice(0, 24);
    const b = String(rel?.b ?? '').trim().slice(0, 24);
    if (!a || !b || a === b) {
      notes.push(`关系端点无效（a/b 需为两个不同的名字），跳过：${a || '?'} - ${b || '?'}`);
      continue;
    }
    out.relations.push({
      a,
      b,
      label: String(rel?.label ?? '').trim().slice(0, 24),
      strength: Math.max(1, Math.min(5, Number(rel?.strength) || 1)),
    });
  }

  return { ...out, notes };
}

// 把校验后的 emerge 落地到 state（regions -> entities -> relationships 顺序）。返回已添加摘要。
export function applyEmerge(state, emerged) {
  const added = { regions: [], entities: [] };
  for (const r of emerged.regions) {
    if (state.regions[r.id]) continue;
    state.regions[r.id] = { id: r.id, name: r.name, desc: r.desc, connectsTo: [...r.connectsTo] };
    // 双向连接
    for (const c of r.connectsTo) {
      if (state.regions[c] && !state.regions[c].connectsTo.includes(r.id)) {
        state.regions[c].connectsTo.push(r.id);
      }
    }
    added.regions.push(r.id);
  }
  for (const e of emerged.entities) {
    const entity = createEntity(state, {
      name: e.name,
      kind: e.kind,
      regionId: e.regionId,
      flags: { emerged: true, ...(e.secret ? { secret: true } : {}) },
    });
    entity.story = e.story;
    if (e.memories.length) {
      state.memories[entity.id] = e.memories.map((m, i) => ({
        id: `mem_${entity.id}_${i}`,
        category: m.category,
        text: m.text,
        tags: m.tags,
        beat: state.beat,
      }));
    }
    added.entities.push(entity.id);
  }
  // 关系：端点是名字或内部 id，先按 id 直查，再按名字解析（含本批刚涌现的 NPC）
  const nameToId = new Map();
  for (const [id, entity] of Object.entries(state.entities)) {
    if (!nameToId.has(entity.name)) nameToId.set(entity.name, id);
  }
  const resolveRef = (ref) => (state.entities[ref] ? ref : nameToId.get(ref) ?? null);
  const addedRelations = [];
  const setRel = (a, b, label, strength) => {
    if (!state.entities[a] || !state.entities[b] || a === b) return;
    const list = (state.relationships[a] ||= []);
    const found = list.find((r) => r.targetId === b);
    if (found) {
      found.strength = Math.min(5, Math.max(found.strength, strength));
      if (label) found.label = label;
    } else {
      list.push({ targetId: b, label: label || '初识', strength, note: '', updatedBeat: state.beat });
    }
  };
  for (const rel of emerged.relations) {
    const a = resolveRef(rel.a);
    const b = resolveRef(rel.b);
    if (!a || !b || a === b) continue;
    setRel(a, b, rel.label, rel.strength);
    setRel(b, a, rel.label, rel.strength);
    addedRelations.push(`${rel.a} ~ ${rel.b}: ${rel.label || '初识'}`);
  }
  return { ...added, relations: addedRelations };
}

// 挂到 Room.prototype：在 beat 结算后按检定结果采纳世界涌现。
export function installEmerge(Room) {
  Room.prototype.commitEmerge = function commitEmerge(group) {
    if (!group?.emerge) return null;
    // 需要检定但失败 -> 不生成（符合"检定才能发现/抵达"的语义）
    if (group.check && group.check.success === false) return null;
    const checked = validateEmerge(group.emerge, this.state);
    const nothing = !checked.regions.length && !checked.entities.length && !checked.relations.length;
    if (nothing) return null;
    const added = applyEmerge(this.state, checked);
    // 新区域/NPC/关系落地后同步真值与在场成员，让地图/角色列表刷新
    if (added.regions.length || added.entities.length) {
      // 涌现要有"看得见"的痕迹：在叙事流里报一条，否则玩家/ GM 无法察觉世界正在生长。
      const names = (ids, source) => ids.map((id) => source[id]?.name ?? id);
      const parts = [];
      if (added.regions.length) parts.push(`新地点「${names(added.regions, this.state.regions).join('」「')}」`);
      if (added.entities.length) parts.push(`新登场「${names(added.entities, this.state.entities).join('」「')}」`);
      if (added.relations?.length) parts.push('人物关系起了变化');
      this.appendEvent({
        type: 'world.emerged',
        actorId: group.actorId,
        regionId: this.state.entities[group.actorId]?.regionId ?? this.state.startRegion,
        audience: { kind: 'public' },
        narration: { text: `【世界延展】${parts.join('，')}。` },
        cause: { mode: 'emerge' },
      });
      this.pushSnapshots();
      this.broadcastPresence();
    }
    this.telemetry?.record({ kind: 'verdict', roomId: this.id, purpose: 'emerge', regions: added.regions, entities: added.entities, relations: added.relations, notes: checked.notes });
    return { added, notes: checked.notes };
  };
}
