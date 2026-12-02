// M8 准备大厅与角色创建（L3 mixin）：挂载到 Room.prototype。
// 只编排房间阶段与角色创建，判定与属性模板生成委托 L0/L2。
// 丰富化流程：房主文本/预设 → AI 生成世界书 → 全员准备 → AI 依世界书定属性 → 加点 → 进入。
import { normalizeWorldview, worldviewSummary } from './worldview.js';
import { presetById } from './worldviews.js';
import { validateAttributes, generateAttributeTemplate } from './attributes.js';
import { generateWorldbook, WORLDBOOK_MIN_ENTRIES } from './worldbook-gen.js';
import { standardizeEntries } from './worldbook.js';
import { personalityById } from './ai-mate.js';
import { createEntity } from './state.js';
import { log } from './logger.js';

// 把服务商的原始报错翻译成用户能直接照做的诊断（模型下线/无权限是本次真机暴露的高频故障）。
function diagnoseModelError(message) {
  const text = String(message ?? '');
  if (/MODEL_NOT_AVAILABLE|模型不可用/i.test(text)) return '所选模型已被服务商下线，请在「主 API 设置」换一个可用模型后重试';
  if (/MODEL_CALL_FAILED|permission/i.test(text)) return '当前 API Key 对该模型没有调用权限，请换一个模型或更新 Key';
  if (/timeout|aborted/i.test(text)) return '模型响应超时，可稍后重试或改用更快的模型';
  if (/401|403|invalid_api|authentication/i.test(text)) return 'API Key 无效或已失效，请检查「主 API 设置」';
  if (/429|rate.?limit|quota/i.test(text)) return '模型调用配额不足或被限流，请稍后再试';
  return text;
}

function safeSend(member, message) {
  try {
    member.send?.(message);
  } catch {
    /* 连接已断，交给 hub 清理 */
  }
}

// 按模板预算把属性点从各维 min 起分配（不超 max）。boostKeys 命中的维度（id/label 含关键词）优先多投点。
function distributeAttributes(defs, budget, boostKeys = []) {
  const out = {};
  for (const def of defs) out[def.id] = def.min;
  const isBoost = (def) => boostKeys.some((k) => def.id.toLowerCase().includes(String(k).toLowerCase()) || def.label.includes(String(k)));
  const boosted = defs.filter(isBoost);
  const rest = defs.filter((d) => !isBoost(d));
  let left = Math.max(0, Math.floor(budget ?? 0));
  const order = boosted.length ? [...boosted, ...boosted, ...rest] : defs; // 强项先各 +1 一轮再循环
  let changed = true;
  while (left > 0 && changed) {
    changed = false;
    for (const def of order) {
      if (left <= 0) break;
      if (out[def.id] < def.max) {
        out[def.id] += 1;
        left -= 1;
        changed = true;
      }
    }
  }
  return out;
}

const lobbyMethods = {
  // 在线真人玩家（排除 AI 队友）：开局检查/自动就绪/人数判定只看真人。
  onlinePlayers() {
    return [...this.members.values()].filter(
      (member) => member.online && !member.ai && this.state.entities[member.entityId]?.kind === 'player',
    );
  },

  // 在线成员（含 AI 队友）：成员列表展示用。
  onlineMembers() {
    return [...this.members.values()].filter((member) => member.online);
  },

  phaseView() {
    return {
      type: 'phase.changed',
      phase: this.state.phase,
      worldview: worldviewSummary(this.state.worldview),
      members: this.onlineMembers().map((member) => ({
        entityId: member.entityId,
        name: this.state.entities[member.entityId]?.name ?? member.name,
        created: member.created,
        ready: member.ready,
        role: member.role,
        ai: Boolean(member.ai),
      })),
      rules: { ...this.state.rules },
    };
  },

  broadcastPhase() {
    this.broadcast(this.phaseView());
    this.telemetry?.record({ kind: 'phase', roomId: this.id, phase: this.state.phase });
  },

  // ---------- 丰富化流程：世界书生成 -> 全员准备 -> AI 定属性 -> 加点 -> 进入 ----------

  // 安装世界书产物：区域地图 + 条目 + 主线 + NPC 实体（story/记忆/关系初始化）。
  // regions 存在时替换默认区域（让地图贴合世界观），startRegion 为玩家初始所在。
  installWorldbookArtifacts({ entries = [], npcs = [], storyline = '', opening = [], regions = null, startRegion = null } = {}) {
    if (!this.state.worldview) return;
    const isWorldbook = Boolean(regions && Object.keys(regions).length);
    // 1. 区域地图：新世界书整体替换旧地图（去掉硬编码酒馆/上一版区域）
    if (isWorldbook) {
      this.state.regions = structuredClone(regions);
      this.state.startRegion = startRegion && regions[startRegion] ? startRegion : Object.keys(regions)[0];
      // 重建：移除上一版世界书生成的 NPC 实体与其记忆（玩家/AI 队友保留）
      for (const [id, entity] of Object.entries(this.state.entities)) {
        if (entity.kind === 'npc' && entity.flags?.wb) {
          delete this.state.entities[id];
          delete this.state.memories[id];
          delete this.state.relationships[id];
          for (const list of Object.values(this.state.relationships)) {
            if (Array.isArray(list)) {
              for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].targetId === id) list.splice(i, 1);
            }
          }
        }
      }
    } else {
      this.state.startRegion = this.state.startRegion || Object.keys(this.state.regions)[0] || 'hall';
    }
    const start = this.state.startRegion;
    // 区域被替换后，落在已不存在区域的实体（含玩家）迁到起始区域
    for (const entity of Object.values(this.state.entities)) {
      if (!this.state.regions[entity.regionId]) entity.regionId = start;
    }
    this.state.worldview.worldbook = standardizeEntries({ entries });
    this.state.worldview.storyline = String(storyline ?? '').slice(0, 500);
    this.state.worldview.opening = Array.isArray(opening) ? opening.map(String).slice(0, 8) : [];
    for (const npc of npcs) {
      if (!npc || !npc.name) continue;
      const regionId = this.state.regions[npc.regionId] ? npc.regionId : start;
      let entity = Object.values(this.state.entities).find((e) => e.kind === 'npc' && e.name === npc.name);
      if (!entity) entity = createEntity(this.state, { name: npc.name, kind: 'npc', regionId, flags: { wb: true } });
      else entity.flags = { ...(entity.flags || {}), wb: true };
      entity.story = String(npc.story ?? '').slice(0, 200);
      this.state.memories[entity.id] = (Array.isArray(npc.memories) ? npc.memories : [])
        .slice(0, 8)
        .map((m, i) => ({
          id: `mem_${entity.id}_${i}`,
          category: String(m.category ?? '记忆').slice(0, 24),
          text: String(m.text ?? '').slice(0, 300),
          tags: Array.isArray(m.tags) ? m.tags.slice(0, 8).map(String) : [],
          beat: 0,
        }));
    }
    this.recomputeRelationships();
  },

  // 房主输入文本 -> AI 按专业规范生成世界书（条目/分类/分层/NPC档案/主线）。
  async generateWorldbookFromText(member, text) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以生成世界书');
    if (!['lobby', 'worldbook'].includes(this.state.phase)) {
      return this.reject(member, 'phase_locked', `当前阶段（${this.state.phase}）不能生成世界书`);
    }
    // 世界书是结构化 JSON 产出，优先用较快的 attributes 角色模型，避免慢叙事模型(neohorse 带 reasoning)生成超时；未配置则回退 narrator。
    let wbClient = null;
    if (this.llm?.role) {
      const attr = this.llm.role('attributes');
      wbClient = attr?.enabled ? attr : this.llm.role('narrator');
    } else {
      wbClient = this.llm;
    }
    const rawChatJson = wbClient?.chatJson;
    if (typeof rawChatJson !== 'function' || wbClient?.enabled === false) {
      return this.reject(member, 'llm_not_configured', '模型未配置，无法生成世界书');
    }
    const chatJson = (args) => rawChatJson({ ...args, telemetry: { roomId: this.id, purpose: 'worldbook', actorId: member.entityId } });
    const brief = String(text ?? '').trim().slice(0, 2000);
    if (!brief) return this.reject(member, 'bad_text', '请输入想要的世界描述');
    this.broadcast({ type: 'worldbook.generating', text: brief });
    try {
      const gen = await generateWorldbook({ chatJson, text: brief });
      const worldview = normalizeWorldview({
        spec: 'chara_card_v2',
        data: {
          name: gen.name,
          scenario: gen.scenario,
          system_prompt: gen.systemPrompt || '你是一位中立说书人（GM）：裁决行动、推进事件，只描述可感知结果，不替玩家做决定。',
          goal: gen.goal,
        },
      });
      this.state.worldview = worldview;
      this.installWorldbookArtifacts({ entries: gen.entries, npcs: gen.npcs, storyline: gen.storyline, opening: gen.opening, regions: gen.regions, startRegion: gen.startRegion });
      this.state.phase = 'worldbook';
      this.appendEvent({
        type: 'worldview.set',
        actorId: member.entityId,
        regionId: this.state.entities[member.entityId]?.regionId ?? 'hall',
        audience: { kind: 'public' },
        narration: { text: `房主${member.name}生成了世界书「${gen.name}」（${gen.entries.length} 条、${gen.npcs.length} 位要人）。` },
        cause: { mode: 'lobby' },
      });
      this.scheduleSnapshot(true);
      safeSend(member, { type: 'worldview.updated', worldview: worldviewSummary(worldview) });
      this.broadcast({ type: 'worldbook.ready', total: gen.entries.length });
      this.broadcastPhase();
      log.info('room', `世界书生成 ${this.id}：${gen.name}（${gen.entries.length} 条，${gen.npcs.length} NPC）`);
      return true;
    } catch (error) {
      const raw = String(error?.message ?? error);
      const diagnosis = diagnoseModelError(raw);
      log.warn('room', `世界书生成失败 ${this.id}：${diagnosis}（${raw.slice(0, 200)}）`);
      // 必须广播失败：否则前端 generating 状态无出口，按钮永久禁用，看起来像"卡死"。
      // error=可直接展示的诊断；detail=原始报错（供排查/测试断言）。
      this.broadcast({ type: 'worldbook.failed', error: diagnosis, detail: raw.slice(0, 300) });
      return this.reject(member, 'worldbook_gen_failed', `世界书生成失败：${diagnosis}`);
    }
  },

  // 房主查看世界书（含 GM 私藏条目，仅房主可见）。
  worldbookGet(member) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以查看世界书');
    const worldview = this.state.worldview;
    safeSend(member, {
      type: 'worldbook.entries',
      entries: worldview?.worldbook ?? [],
      storyline: worldview?.storyline ?? '',
    });
    return true;
  },

  // 房主编辑世界书（条目数不低于规范下限）。
  worldbookSet(member, { entries, storyline } = {}) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以编辑世界书');
    if (!this.state.worldview) return this.reject(member, 'no_worldview', '尚未设置世界观');
    const book = standardizeEntries({ entries });
    if (book.length < WORLDBOOK_MIN_ENTRIES) {
      return this.reject(member, 'worldbook_too_small', `世界书条目不足 ${WORLDBOOK_MIN_ENTRIES} 条（当前 ${book.length}）`);
    }
    this.state.worldview.worldbook = book;
    if (storyline !== undefined) this.state.worldview.storyline = String(storyline).slice(0, 500);
    this.scheduleSnapshot(true);
    this.broadcast({ type: 'worldbook.updated', total: book.length });
    log.info('room', `世界书编辑 ${this.id}：${book.length} 条`);
    return true;
  },

  // 房主上传世界观卡（兼容旧路径）：lobby/creating/worldbook -> worldbook 阶段，等待全员准备。
  async setWorldview(member, card) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以设置世界观卡');
    if (!['lobby', 'worldbook', 'creating'].includes(this.state.phase)) {
      return this.reject(member, 'phase_locked', `当前阶段（${this.state.phase}）不允许改世界观卡`);
    }
    let worldview;
    try {
      worldview = normalizeWorldview(card);
    } catch (error) {
      const code = error?.code ?? 'bad_worldview';
      return this.reject(member, code, `世界观卡无效：${error?.message ?? error}`);
    }
    this.state.worldview = worldview;
    this.installWorldbookArtifacts({ entries: card?.worldbook ?? [], npcs: card?.npcs ?? [], storyline: card?.storyline ?? '', opening: card?.opening });
    if (['lobby', 'creating'].includes(this.state.phase)) this.state.phase = 'worldbook';
    this.appendEvent({
      type: 'worldview.set',
      actorId: member.entityId,
      regionId: this.state.entities[member.entityId]?.regionId ?? 'hall',
      audience: { kind: 'public' },
      narration: { text: `房主${member.name}设定了世界观「${worldview.name}」。` },
      cause: { mode: 'lobby' },
    });
    this.scheduleSnapshot(true);
    safeSend(member, { type: 'worldview.updated', worldview: worldviewSummary(worldview) });
    this.broadcast({ type: 'worldbook.ready', total: this.state.worldview.worldbook?.length ?? 0 });
    this.broadcastPhase();
    log.info('room', `世界观设置 ${this.id}：${worldview.name}`);
    return true;
  },

  // 快照恢复后兜底：世界观在但属性模板缺失（生成中崩溃），用默认模板重新生成保证可玩。
  async ensureAttributeTemplate() {
    if (!this.state.worldview || this.state.worldview.attributes) return;
    await this.generateAttributes({ data: {} }, this.state.worldview, null);
  },

  // 应用内置预设世界观：自带固定属性模板 -> 即点即用，直接进入捏角色(creating)，
  // 不等全员准备、不走 AI 生成属性（AI 定属性是 setWorldview/世界书生成的路径）。
  applyWorldviewPreset(member, presetId) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以设置世界观卡');
    if (!['lobby', 'worldbook', 'creating'].includes(this.state.phase)) {
      return this.reject(member, 'phase_locked', `当前阶段（${this.state.phase}）不允许改世界观卡`);
    }
    const preset = presetById(presetId);
    if (!preset) return this.reject(member, 'unknown_preset', `未知预设: ${presetId}`);
    const worldview = normalizeWorldview(preset.card);
    this.state.worldview = worldview;
    this.installWorldbookArtifacts({
      entries: preset.card?.worldbook ?? [],
      npcs: preset.card?.npcs ?? [],
      storyline: preset.card?.storyline ?? '',
      regions: preset.regions ?? null,
      startRegion: preset.startRegion ?? null,
    });
    // 预设固定属性直接就位
    const attributes = preset.attributes.map((def) => ({ ...def }));
    worldview.attributes = attributes;
    worldview.attributePoints = preset.attributePoints;
    this.presetFallback = { attributes: attributes.map((d) => ({ ...d })), attributePoints: preset.attributePoints };
    this.state.phase = 'creating';
    this.appendEvent({
      type: 'worldview.set',
      actorId: member.entityId,
      regionId: this.state.entities[member.entityId]?.regionId ?? 'hall',
      audience: { kind: 'public' },
      narration: { text: `房主${member.name}启用了预设世界观「${worldview.name}」，属性模板已就位。` },
      cause: { mode: 'lobby' },
    });
    this.scheduleSnapshot(true);
    safeSend(member, { type: 'worldview.updated', worldview: worldviewSummary(worldview) });
    this.broadcast({
      type: 'worldview.attributes.ready',
      source: 'preset',
      attributePoints: preset.attributePoints,
      attributes: attributes.map((d) => ({ ...d })),
    });
    this.autoCreateAiRoles();
    this.broadcastPhase();
    log.info('room', `世界观预设 ${this.id}：${worldview.name}（即点即用，属性 ${attributes.length} 维/预算 ${preset.attributePoints}，worldbook ${this.state.worldview.worldbook?.length ?? 0} 条）`);
    return true;
  },

  // 列出已保存的世界模板（供前端选择）。
  worldTemplatesList(member) {
    const list = this.worldTemplates?.list?.() ?? [];
    safeSend(member, { type: 'world.templates', templates: list });
    return true;
  },

  // 房主保存当前世界地基（世界观+世界书+地图+NPC+属性）为可复用模板。
  saveWorldTemplate(member, name) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以保存世界');
    if (!this.state.worldview) return this.reject(member, 'no_worldview', '尚未设定世界观，无可保存');
    if (!this.worldTemplates) return this.reject(member, 'world_templates_off', '世界模板未启用');
    const template = this.worldTemplates.save(this.state, name || this.state.worldview.name);
    this.telemetry?.record({ kind: 'phase', roomId: this.id, phase: this.state.phase, note: `save-template:${template.id}` });
    this.broadcast({ type: 'world.saved', template: { id: template.id, name: template.name } });
    this.worldTemplatesList(member);
    log.info('room', `世界已保存 ${this.id}：${template.name}（worldbook ${template.worldbook.length}，npc ${template.npcs.length}，区域 ${Object.keys(template.regions).length}，属性 ${template.attributes?.length ?? 0}）`);
    return template;
  },

  // 载入已保存世界模板：地图/世界书/NPC/主线直接就位；属性齐全则即点即用进 creating，缺则回 worldbook 等准备生成。
  applyWorldTemplate(member, templateId) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以设置世界观卡');
    if (!['lobby', 'worldbook', 'creating'].includes(this.state.phase)) {
      return this.reject(member, 'phase_locked', `当前阶段（${this.state.phase}）不允许改世界观`);
    }
    const template = this.worldTemplates?.get?.(templateId);
    if (!template) return this.reject(member, 'unknown_template', `未知世界模板: ${templateId}`);
    const worldview = normalizeWorldview(template.card);
    worldview.worldbook = Array.isArray(template.worldbook) ? template.worldbook : [];
    worldview.storyline = template.storyline || '';
    this.state.worldview = worldview;
    this.installWorldbookArtifacts({
      entries: template.worldbook,
      npcs: template.npcs,
      storyline: template.storyline,
      opening: template.opening,
      regions: template.regions,
      startRegion: template.startRegion,
    });
    this.appendEvent({
      type: 'worldview.set',
      actorId: member.entityId,
      regionId: this.state.entities[member.entityId]?.regionId ?? this.state.startRegion ?? 'hall',
      audience: { kind: 'public' },
      narration: { text: `房主${member.name}载入了已保存的世界「${worldview.name}」。` },
      cause: { mode: 'lobby' },
    });
    this.scheduleSnapshot(true);
    safeSend(member, { type: 'worldview.updated', worldview: worldviewSummary(worldview) });
    if (Array.isArray(template.attributes) && template.attributes.length && Number.isFinite(template.attributePoints)) {
      // 地基完整：属性直接复用，即点即用
      worldview.attributes = template.attributes.map((d) => ({ ...d }));
      worldview.attributePoints = template.attributePoints;
      this.presetFallback = { attributes: worldview.attributes.map((d) => ({ ...d })), attributePoints: template.attributePoints };
      this.state.phase = 'creating';
      this.broadcast({ type: 'worldview.attributes.ready', source: 'world', attributePoints: template.attributePoints, attributes: worldview.attributes.map((d) => ({ ...d })) });
      this.autoCreateAiRoles();
      this.broadcastPhase();
      log.info('room', `载入世界模板 ${this.id}：${worldview.name}（复用属性 ${worldview.attributes.length} 维，地图 ${Object.keys(template.regions).length} 区）`);
      return true;
    }
    // 缺属性：回 worldbook 阶段，等待全员准备后 AI 依世界书生成
    this.state.phase = 'worldbook';
    this.broadcast({ type: 'worldbook.ready', total: this.state.worldview.worldbook?.length ?? 0 });
    this.broadcastPhase();
    log.info('room', `载入世界模板 ${this.id}：${worldview.name}（缺属性，待生成）`);
    return true;
  },

  deleteWorldTemplate(member, templateId) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以删除世界');
    const ok = this.worldTemplates?.remove?.(templateId);
    if (!ok) return this.reject(member, 'unknown_template', `未知世界模板: ${templateId}`);
    this.worldTemplatesList(member);
    return true;
  },

  // 全员准备：worldbook 阶段成员点"准备"；全员 ready 后触发 AI 依世界书生成属性。
  // AI 队友自动建角：属性模板就绪后，为每个尚未创建的 AI 队友按预算分配默认属性并创建角色，
  // 使其像真人一样有属性/性格，参与后续行动与复盘（修复"AI 不会自己就绪"导致属性缺失）。
  autoCreateAiRoles() {
    const defs = this.state.worldview?.attributes;
    if (!Array.isArray(defs) || !Array.isArray(this.aiMates)) return;
    for (const mateRef of this.aiMates) {
      const member = this.memberByEntity(mateRef.entityId);
      if (!member || member.created) continue;
      const entity = this.state.entities[mateRef.entityId];
      const personality = personalityById(mateRef.personalityId);
      const attrs = distributeAttributes(defs, this.state.worldview?.attributePoints, personality.attrKeys ?? []);
      const label = personality.title ? `${entity?.name ?? personality.name}·${personality.title}` : `${entity?.name ?? 'AI 队友'}（AI 队友）`;
      this.createRole(member, {
        personality: label,
        appearance: '',
        attributes: attrs,
      });
    }
  },

  prepare(member) {
    if (this.state.phase !== 'worldbook') return this.reject(member, 'phase_locked', `当前阶段（${this.state.phase}）不能准备`);
    member.ready = true;
    this.scheduleSnapshot(true);
    this.broadcast({ type: 'member.prepared', entityId: member.entityId, name: member.name });
    this.maybeGenerateAttributes();
    this.broadcastPhase();
    return true;
  },

  // 全员在线玩家已准备 -> worldbook -> creating，AI 依世界书生成属性（异步，不阻塞）。
  async maybeGenerateAttributes() {
    const players = this.onlinePlayers();
    if (this.state.phase !== 'worldbook' || !players.length || !players.every((member) => member.ready)) return;
    this.state.phase = 'creating';
    this.broadcast({ type: 'worldview.attributes.generating' });
    this.broadcastPhase();
    await this.generateAttributes({ data: {} }, this.state.worldview, null);
  },

  // 依据世界观+世界书调用 LLM 生成专属属性模板；失败回退预设/默认模板。
  async generateAttributes(rawCard, worldview, member) {
    const worldbookEntries = this.state.worldview?.worldbook ?? [];
    const rawChatJson = (this.llm?.role ? this.llm.role('attributes') : this.llm)?.chatJson;
    const chatJson = typeof rawChatJson === 'function'
      ? (args) => rawChatJson({ ...args, telemetry: { roomId: this.id, purpose: 'attributes' } })
      : rawChatJson;
    const template = await generateAttributeTemplate({ rawCard, worldview, worldbookEntries, chatJson });
    let finalTemplate = template;
    if (template.source === 'default' && this.presetFallback) {
      finalTemplate = { ...this.presetFallback, source: 'preset' };
    }
    this.state.worldview.attributes = finalTemplate.attributes;
    this.state.worldview.attributePoints = finalTemplate.attributePoints;
    this.scheduleSnapshot(true);
    for (const m of this.onlineMembers()) {
      safeSend(m, {
        type: 'worldview.attributes.ready',
        source: finalTemplate.source,
        attributePoints: finalTemplate.attributePoints,
        attributes: finalTemplate.attributes.map((def) => ({ ...def })),
      });
    }
    this.autoCreateAiRoles();
    this.broadcastPhase();
    log.info('room', `属性模板生成 ${this.id}：${finalTemplate.attributes.length} 维（来源 ${finalTemplate.source}）`);
    return finalTemplate;
  },

  // 玩家创建/修改角色：填性格外貌 + 分配属性点，超预算/域非法拒绝。
  createRole(member, payload) {
    if (!['creating', 'ready'].includes(this.state.phase)) {
      return this.reject(member, 'phase_locked', `当前阶段（${this.state.phase}）不能创建角色`);
    }
    const worldview = this.state.worldview;
    if (!worldview) return this.reject(member, 'no_worldview', '房主尚未上传世界观卡');
    const defs = worldview.attributes;
    if (!defs) return this.reject(member, 'attributes_not_ready', '属性模板生成中，请稍候再分配');
    const personality = String(payload.personality ?? '').trim().slice(0, 200);
    const appearance = String(payload.appearance ?? '').trim().slice(0, 200);
    if (!personality) return this.reject(member, 'bad_personality', '性格不能为空');
    const check = validateAttributes(payload.attributes, defs, worldview.attributePoints);
    if (!check.ok) return this.reject(member, 'bad_attributes', check.reason);
    const entity = this.state.entities[member.entityId];
    if (!entity) return this.reject(member, 'unknown_actor', '角色不存在');
    entity.attrs = { ...entity.attrs, ...check.attrs, personality, appearance };
    member.created = true;
    member.ready = false;
    this.scheduleSnapshot(true);
    safeSend(member, {
      type: 'role.updated',
      ok: true,
      spent: check.spent,
      budget: check.budget,
      attributes: { ...check.attrs },
    });
    this.syncPhase();
    log.info('room', `角色创建 ${this.id}：${entity.name}（${check.spent}/${check.budget} 点）`);
    return true;
  },

  // 阶段推进：worldbook（全员准备）-> creating（AI 定属性后加点）-> ready（全员已加点）。
  syncPhase() {
    const players = this.onlinePlayers();
    if (this.state.phase === 'worldbook' && players.length && players.every((member) => member.ready)) {
      void this.maybeGenerateAttributes();
    } else if (this.state.phase === 'creating' && players.length && players.every((member) => member.created)) {
      this.state.phase = 'ready';
    }
    this.broadcastPhase();
  },

  // 房主开局：硬校验（世界观卡在、属性模板就绪、全员在线玩家已创建且属性合法、规则合法）。
  tryStart(member) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以开始游戏');
    if (this.state.phase === 'playing') return this.reject(member, 'already_playing', '游戏已开始');
    const players = this.onlinePlayers();
    if (!this.state.worldview) return this.reject(member, 'no_worldview', '房主尚未上传世界观卡');
    if (!this.state.worldview.attributes) {
      return this.reject(member, 'attributes_not_ready', '属性模板尚未生成，无法开局');
    }
    if (!players.length) return this.reject(member, 'no_players', '没有在线玩家');
    for (const player of players) {
      const entity = this.state.entities[player.entityId];
      const name = entity?.name ?? player.name;
      if (!player.created) return this.reject(member, 'not_created', `玩家「${name}」尚未创建角色`);
      const check = validateAttributes(entity.attrs, this.state.worldview.attributes, this.state.worldview.attributePoints);
      if (!check.ok) return this.reject(member, 'bad_attributes', `玩家「${name}」：${check.reason}`);
    }
    if (!(this.state.rules.damageCap > 0)) return this.reject(member, 'bad_rules', 'damageCap 必须大于 0');
    this.state.phase = 'playing';
    this.playOpening();
    this.scheduleSnapshot(true);
    this.broadcast({ type: 'game.started' });
    this.broadcastPhase();
    log.info('room', `游戏开始 ${this.id}：${players.length} 名玩家`);
    return true;
  },

  // 房主手动结束。
  endGame(member, reason = '') {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以结束游戏');
    if (this.state.phase !== 'playing') {
      return this.reject(member, 'phase_locked', `当前不是进行中（${this.state.phase}）`);
    }
    this.state.phase = 'ended';
    this.scheduleSnapshot(true);
    this.broadcast({ type: 'game.ended', reason: String(reason).slice(0, 200) });
    this.broadcastPhase();
    log.info('room', `游戏结束 ${this.id}`);
    return true;
  },

  // 房主重开：ended -> lobby，清空创建/就绪标志（保留实体与世界观）。
  restartGame(member) {
    if (member.role !== 'host') return this.reject(member, 'host_only', '只有房主可以重新开局');
    if (this.state.phase !== 'ended') {
      return this.reject(member, 'phase_locked', `只有结束后可重开（${this.state.phase}）`);
    }
    this.state.phase = 'lobby';
    for (const player of this.members.values()) {
      player.created = false;
      player.ready = false;
    }
    this.scheduleSnapshot(true);
    this.broadcastPhase();
    log.info('room', `游戏重开 ${this.id}`);
    return true;
  },
};

export function installLobby(Room) {
  Object.assign(Room.prototype, lobbyMethods);
  return Room;
}
