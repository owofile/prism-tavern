// 感知与视角分发（DOC-06）：可见性谓词 + 知识交集 + 泄漏检测。
const AUDIENCE_KINDS = new Set(['public', 'region', 'entities', 'gm', 'secret']);

export function isVisible(event, viewer, state) {
  const audience = event.audience ?? { kind: 'public' };
  if (!AUDIENCE_KINDS.has(audience.kind)) return false;

  const exclude = event.visibility?.exclude ?? [];
  if (viewer?.entityId && exclude.includes(viewer.entityId)) return false;

  switch (audience.kind) {
    case 'public':
      return true;
    case 'region': {
      const entity = viewer?.entityId ? state.entities[viewer.entityId] : null;
      return Boolean(entity && entity.regionId === audience.regionId);
    }
    case 'entities': {
      const ids = audience.entityIds ?? (audience.entityId ? [audience.entityId] : []);
      return Boolean(viewer?.entityId) && ids.includes(viewer.entityId);
    }
    case 'gm':
      return viewer?.role === 'host';
    case 'secret': {
      const ids = audience.entityIds ?? [];
      return Boolean(viewer?.entityId) && ids.includes(viewer.entityId);
    }
    default:
      return false;
  }
}

// 知识交集：一条个体事实只有在受众每人都知情时才能进入公共叙事（DOC-06 6.2）
export function knowledgeIntersection(state, viewerIds) {
  const knownSecrets = viewerIds.map((id) => new Set(state.knowledge?.[id]?.knownSecrets ?? []));
  const sharedSecrets = new Set();
  if (knownSecrets.length) {
    for (const secret of knownSecrets[0]) {
      if (knownSecrets.every((set) => set.has(secret))) sharedSecrets.add(secret);
    }
  }
  // 玩家名属于客观身份，不构成秘密；秘密实体（flags.secret）只在全员知情时纳入
  const names = new Set();
  for (const entity of Object.values(state.entities)) {
    if (entity.flags?.secret) {
      if (viewerIds.every((id) => state.knowledge?.[id]?.knownSecrets?.includes(entity.id))) {
        names.add(entity.name);
      }
    } else {
      names.add(entity.name);
    }
  }
  return { names, secrets: sharedSecrets };
}

export function findNarrationLeaks(text, allowedNames, state) {
  const leaks = [];
  for (const entity of Object.values(state.entities)) {
    if (allowedNames.has(entity.name)) continue;
    if (entity.name && text.includes(entity.name)) leaks.push(entity.name);
  }
  return leaks;
}

export function projectStateForViewer(state, viewer) {
  const isHost = viewer?.role === 'host';
  const knowledge = viewer?.entityId ? state.knowledge?.[viewer.entityId] : null;
  const knownSecrets = new Set(knowledge?.knownSecrets ?? []);

  const entities = {};
  for (const [id, entity] of Object.entries(state.entities)) {
    const isSelf = id === viewer?.entityId;
    const isSecret = Boolean(entity.flags?.secret);
    if (isSecret && !isHost && !isSelf && !knownSecrets.has(id)) continue;
    const clone = structuredClone(entity);
    // 非知情者不应看到“这是秘密实体”这件事本身（DOMAIN-MODEL 8）
    if (isSecret && !isHost && !isSelf) delete clone.flags.secret;
    entities[id] = clone;
  }

  // 人脉图：可见实体为节点，两端都可见的关系为边（去重）。无关联的实体自然孤立。
  const graphNodes = Object.keys(entities);
  const graphEdges = [];
  const graphSeen = new Set();
  for (const [srcId, list] of Object.entries(state.relationships ?? {})) {
    if (!entities[srcId]) continue;
    for (const rel of list ?? []) {
      if (!entities[rel.targetId]) continue;
      const key = srcId < rel.targetId ? `${srcId}|${rel.targetId}` : `${rel.targetId}|${srcId}`;
      if (graphSeen.has(key)) continue;
      graphSeen.add(key);
      graphEdges.push({ a: srcId, b: rel.targetId, label: rel.label ?? '', strength: rel.strength ?? 0 });
    }
  }

  return {
    seq: state.seq,
    beat: state.beat,
    phase: state.phase,
    mode: state.rules.mode,
    rules: { ...state.rules },
    regions: structuredClone(state.regions),
    entities,
    turn: { ...state.turn, order: [...state.turn.order] },
    // 信息面板：viewer 视角人际关系 + 人脉图 + 全局故事摘要。
    relationships: viewer?.entityId ? state.relationships?.[viewer.entityId] ?? [] : [],
    relationshipGraph: { nodes: graphNodes, edges: graphEdges },
    storySummary: state.storySummary ?? null,
  };
}
