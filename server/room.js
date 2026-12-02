// 房间：成员、真值、事件日志、投递游标。只编排，不判定（判定在 arbiter）。
import { randomBytes } from 'node:crypto';
import { createEntity, createRoomState, applyPatch, PatchError, migrateWorldState } from './state.js';
import { EventLog } from './log.js';
import { isVisible, projectStateForViewer } from './perception.js';
import { arbitrateBatch, canAct } from './arbiter.js';
import { normalizeCard } from './cards.js';
import { installLobby } from './lobby.js';
import { addAIMateToRoom, maybeAIAct as maybeAIActRoom } from './ai-mate.js';
import { installEmerge } from './emergence.js';
import { log } from './logger.js';

export class RoomError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RoomError';
    this.code = code;
  }
}

const ACTIONABLE = new Set(['alive', 'incapacitated']);
// 世界丰富化周期（规则式即时）：关系图每 5 轮重算、故事摘要每 8 轮压缩。
const RELATIONSHIP_EVERY = 5;
const SUMMARY_EVERY = 8;

function safeSend(member, message) {
  try {
    member.send?.(message);
  } catch {
    /* 连接已断，交给 hub 清理 */
  }
}

export class Room {
  constructor({ id, token = '', llm = null, narratorPresets = null, worldTemplates = null, telemetry = null, beatWindowMs = 1200, contextBudget = 3000, sequencer, persistence = null, snapshotIntervalMs = 30000 }) {
    this.id = id;
    this.token = token;
    this.llm = llm;
    this.narratorPresets = narratorPresets;
    this.worldTemplates = worldTemplates;
    this.telemetry = telemetry;
    this.contextBudget = contextBudget;
    this.state = createRoomState(id, { beatWindowMs });
    this.log = new EventLog();
    this.members = new Map();
    this.sequencer = sequencer;
    this.resolving = false;
    this.queue = [];
    this.aiMate = null;
    this.aiMates = [];
    this.cards = new Map(); // entityId -> 标准化角色卡（不进状态、不进判定）

    // 审计与备份（M7）：JSONL 追加写 + 快照定时/成员变化触发
    this.persistence = persistence;
    this.snapshotIntervalMs = snapshotIntervalMs;
    this.snapshotDirty = false;
    this.pendingAudit = null;
    this.snapshotWrite = null;
    this.snapshotTimer = null;
    if (persistence) {
      this.snapshotTimer = setInterval(() => void this.flushSnapshot(), snapshotIntervalMs);
      if (typeof this.snapshotTimer.unref === 'function') this.snapshotTimer.unref();
    }

    // 无硬编码常驻 NPC：在场角色由世界书生成的 npcs + 玩家组成（区域地图同理随世界书替换）。
  }

  get memberCount() {
    return [...this.members.values()].filter((member) => member.online).length;
  }

  hasHost() {
    return [...this.members.values()].some((member) => member.role === 'host');
  }

  memberByEntity(entityId) {
    for (const member of this.members.values()) {
      if (member.entityId === entityId) return member;
    }
    return null;
  }

  cardOf(entityId) {
    return this.cards.get(entityId) ?? null;
  }

  worldbookEntries() {
    const entries = [];
    // 房间级世界书（房主生成/编辑，随快照持久化）优先
    if (Array.isArray(this.state.worldview?.worldbook)) entries.push(...this.state.worldview.worldbook);
    for (const card of this.cards.values()) {
      if (Array.isArray(card?.worldbook)) entries.push(...card.worldbook);
    }
    return entries;
  }

  viewerOf(member) {
    return { entityId: member.entityId, role: member.role };
  }

  addMember({ sessionId, name, card = null }) {
    let normalized = null;
    if (card && typeof card === 'object') {
      try {
        normalized = normalizeCard(card);
      } catch {
        normalized = null;
      }
    }
    let member = sessionId ? this.members.get(sessionId) : null;
    if (member) {
      member.online = true;
      if (name && name !== member.name) member.name = name;
      if (normalized) this.cards.set(member.entityId, normalized);
      return { member, resumed: true };
    }
    if (this.members.size >= 12) throw new RoomError('room_full', '房间已满（上限 12 人）');

    const start = this.state.startRegion && this.state.regions[this.state.startRegion] ? this.state.startRegion : Object.keys(this.state.regions)[0] || 'hall';
    const entity = createEntity(this.state, { name, kind: 'player', regionId: start });
    if (normalized) this.cards.set(entity.id, normalized);
    const memberId = sessionId || `s_${randomBytes(6).toString('hex')}`;
    member = {
      id: memberId,
      name: entity.name,
      role: this.hasHost() ? 'player' : 'host',
      entityId: entity.id,
      online: true,
      cursor: 0,
      created: false,
      ready: false,
      send: () => {},
    };
    this.members.set(member.id, member);
    this.state.turn.order.push(entity.id);

    this.appendEvent({
      type: 'member_joined',
      actorId: entity.id,
      regionId: entity.regionId,
      audience: { kind: 'public' },
      narration: { text: `${entity.name} 推开酒馆的门走了进来。` },
      cause: { mode: 'presence' },
    });
    this.broadcastPresence();
    this.scheduleSnapshot(true);
    log.info('room', `成员加入 ${this.id}：${entity.name}(${entity.id})`);
    return { member, resumed: false };
  }

  // AI 队友：host 在 lobby 阶段添加（委托 ai-mate）。
  addAIMate(hostMember, personalityId = 'aggressive') {
    return addAIMateToRoom(this, hostMember, personalityId);
  }

  // 响应型跟随：玩家行动结算后 AI 自动跟一次（委托 ai-mate）。
  async maybeAIAct(actions) {
    return maybeAIActRoom(this, actions);
  }

  removeMember(member) {
    if (!member) return;
    member.online = false;
    member.send = () => {};
    this.broadcastPresence();
    this.scheduleSnapshot(true);
    log.info('room', `成员离开 ${this.id}：${member.name}(${member.entityId})`);
  }

  memberList() {
    return [...this.members.values()].map((member) => {
      const entity = this.state.entities[member.entityId];
      return {
        entityId: member.entityId,
        name: entity?.name ?? member.name,
        role: member.role,
        online: member.online,
        status: entity?.status ?? 'retired',
      };
    });
  }

  // 房间摘要（脱敏，供大厅列表）：故事名/阶段/人数/房主在线/是否需口令。
  summary() {
    const members = [...this.members.values()];
    return {
      id: this.id,
      name: this.state.worldview?.name || '未命名酒馆',
      phase: this.state.phase ?? 'lobby',
      mode: this.state.rules?.mode ?? 'free',
      online: this.memberCount,
      total: members.length,
      hostOnline: members.some((member) => member.role === 'host' && member.online),
      seq: this.state.seq ?? 0,
      locked: Boolean(this.token),
    };
  }

  turnView() {
    const { order, index, round } = this.state.turn;
    return {
      round,
      turnIndex: index,
      actorId: order[index] ?? null,
      order: [...order],
    };
  }

  presenceMessage() {
    return { type: 'presence', members: this.memberList() };
  }

  broadcast(message) {
    for (const member of this.members.values()) {
      if (member.online) safeSend(member, message);
    }
  }

  broadcastPresence() {
    this.broadcast(this.presenceMessage());
  }

  snapshotMessage(member) {
    return {
      type: 'snapshot',
      seq: this.state.seq,
      state: projectStateForViewer(this.state, this.viewerOf(member)),
      mode: this.state.rules.mode,
      turn: this.turnView(),
    };
  }

  sendSnapshot(member) {
    safeSend(member, this.snapshotMessage(member));
    member.cursor = this.state.seq;
  }

  pushSnapshots() {
    for (const member of this.members.values()) {
      if (member.online) this.sendSnapshot(member);
    }
  }

  welcomeMessage(member) {
    const entity = this.state.entities[member.entityId];
    return {
      type: 'welcome',
      roomId: this.id,
      seq: this.state.seq,
      mode: this.state.rules.mode,
      snapshot: projectStateForViewer(this.state, this.viewerOf(member)),
      you: {
        entityId: member.entityId,
        name: entity?.name ?? member.name,
        role: member.role,
        sessionId: member.id,
        regionId: entity?.regionId ?? null,
      },
      members: this.memberList(),
      turn: this.turnView(),
    };
  }

  trackKnowledge(member, event) {
    const knowledge = this.state.knowledge[member.entityId];
    if (!knowledge) return;
    knowledge.knownEventIds.push(event.id);
    if (knowledge.knownEventIds.length > 500) knowledge.knownEventIds.shift();
    for (const op of event.patch ?? []) {
      if (op.op === 'set' && /^\/entities\/[^/]+\/status$/.test(op.path)) {
        const targetId = op.path.split('/')[2];
        knowledge.beliefs[targetId] = op.value;
      }
    }
  }

  sendEvent(member, event) {
    if (!isVisible(event, this.viewerOf(member), this.state)) return false;
    safeSend(member, { type: 'event', seq: event.seq, event });
    member.cursor = event.seq;
    this.trackKnowledge(member, event);
    return true;
  }

  deliver(event) {
    let changed = false;
    for (const member of this.members.values()) {
      if (!member.online) continue;
      if (this.sendEvent(member, event)) changed = true;
    }
    if (changed && (event.patch?.length ?? 0) > 0) this.pushSnapshots();
  }

  appendEvent(partial) {
    if (Array.isArray(partial.patch) && partial.patch.length) {
      applyPatch(this.state, partial.patch);
    }
    const event = this.log.append({
      beat: this.state.beat,
      ...partial,
    });
    this.state.seq = event.seq;
    this.deliver(event);
    if (this.persistence) {
      this.pendingAudit = (this.pendingAudit || Promise.resolve())
        .then(() => this.persistence.appendEvent(this.id, event))
        .catch(() => {});
    }
    this.snapshotDirty = true;
    return event;
  }

  // ---------- 审计与备份（M7） ----------

  // 标记需要快照；immediate 为真时立即写（成员加入/离开等低频但重要变更）。
  scheduleSnapshot(immediate = false) {
    this.snapshotDirty = true;
    if (immediate) void this.flushSnapshot();
  }

  // 写当前房间真值到快照文件（原子写）。先等未落盘的审计事件写完，
  // 保证快照永远不早于已审计状态，重启恢复后不会“丢失”最后若干事件。
  // 写入经 this.snapshotWrite 串行化，避免并发 void 调用互相覆盖 tmp/rename。
  async flushSnapshot() {
    if (!this.persistence) return;
    if (this.snapshotDirty) {
      this.snapshotDirty = false;
      if (this.pendingAudit) await this.pendingAudit;
      const payload = this.snapshotPayload();
      this.snapshotWrite = (this.snapshotWrite || Promise.resolve())
        .then(() => this.persistence.writeSnapshot(this.id, payload))
        .catch(() => {});
    }
    if (this.snapshotWrite) await this.snapshotWrite;
  }

  // 快照载荷：完整权威真值（含 knowledge，仅服务端）+ 成员 + 角色卡。
  // 与快照投影不同，这里不裁剪 knowledge——恢复需要它。
  snapshotPayload() {
    return {
      version: 1,
      savedAt: Date.now(),
      state: this.state,
      members: [...this.members.values()].map((member) => ({
        id: member.id,
        name: member.name,
        role: member.role,
        entityId: member.entityId,
        created: Boolean(member.created),
        ready: Boolean(member.ready),
      })),
      cards: Object.fromEntries(this.cards),
    };
  }

  // 从快照恢复：替换真值、重建成员（离线）/角色卡/日志缓冲。
  // 成员/实体由 createEntity 直接写状态（无 patch），故恢复以快照为准。
  restoreFrom(snapshot, recentEvents = []) {
    if (!snapshot || !snapshot.state || typeof snapshot.state !== 'object') return false;
    this.state = snapshot.state;
    this.members = new Map();
    for (const member of snapshot.members ?? []) {
      this.members.set(member.id, {
        id: member.id,
        name: member.name,
        role: member.role,
        entityId: member.entityId,
        online: false,
        cursor: 0,
        created: Boolean(member.created),
        ready: Boolean(member.ready),
        send: () => {},
      });
    }
    this.cards = new Map(Object.entries(snapshot.cards ?? {}));
    const bufferLimit = this.log.bufferLimit;
    const trimmed = Array.isArray(recentEvents) ? recentEvents.slice(-bufferLimit) : [];
    this.log = new EventLog({ bufferLimit });
    this.log.events = trimmed;
    this.log.seq = this.state.seq ?? (trimmed.at(-1)?.seq ?? 0);
    migrateWorldState(this.state);
    return true;
  }

  // 停止定时快照并做最后一次落盘（进程关闭前调用）。
  async stop() {
    if (this.snapshotTimer) clearInterval(this.snapshotTimer);
    this.snapshotTimer = null;
    this.snapshotDirty = true;
    await this.flushSnapshot();
  }


  // 播放专属开场序章（worldview.opening 多段）。首段 type=world.opening，其余 world.pulse。
  // 返回 true 表示播了专属开场；未配置 opening 或已播过则 false。
  playOpening() {
    const opening = this.state.worldview?.opening;
    if (!Array.isArray(opening) || !opening.length) return false;
    if (this.log.events.some((event) => event.type === 'world.opening')) return false;
    const regionId = this.state.startRegion || Object.keys(this.state.regions)[0] || 'hall';
    opening.forEach((para, i) => {
      const text = String(para).trim();
      if (!text) return;
      this.appendEvent({
        type: i === 0 ? 'world.opening' : 'world.pulse',
        regionId,
        audience: { kind: 'public' },
        narration: { text },
        cause: { mode: 'scene' },
      });
    });
    return true;
  }

  ensureOpeningScene() {
    // 世界书已带专属序章：只播它（playOpening 内部防重播），绝不播占位单句。
    if (Array.isArray(this.state.worldview?.opening) && this.state.worldview.opening.length) {
      this.playOpening();
      return;
    }
    if (this.log.events.some((event) => event.type === 'scene.opened')) return;
    const regionId = this.state.startRegion || Object.keys(this.state.regions)[0] || 'hall';
    const region = this.state.regions[regionId];
    const w = this.state.worldview;
    const where = region?.name ?? '这片土地';
    const sceneLine = region?.desc?.trim()
      || (w?.scenario ? String(w.scenario).split(/[。！？!?]/)[0] : '')
      || '你抵达了一处陌生的所在，风声与光影都在等待你的第一步。';
    this.appendEvent({
      type: 'scene.opened',
      regionId,
      audience: { kind: 'public' },
      narration: { text: `${where}——${sceneLine}${sceneLine.endsWith('。') ? '' : '。'}（在这里观察、交谈、行动，或前往相连之处。）` },
      cause: { mode: 'scene' },
    });
  }

  resume(member, lastSeq) {
    if (lastSeq >= this.state.seq) {
      member.cursor = this.state.seq;
      return { replayed: 0, snapshot: false };
    }
    if (!this.log.canReplay(lastSeq)) {
      this.sendSnapshot(member);
      return { replayed: 0, snapshot: true };
    }
    let replayed = 0;
    for (const event of this.log.since(lastSeq)) {
      if (this.sendEvent(member, event)) replayed += 1;
    }
    return { replayed, snapshot: false };
  }

  reject(member, code, reason, actionId = null) {
    safeSend(member, { type: 'action.rejected', actionId, reason, code });
  }

  async submitAction(member, action) {
    if (this.state.phase !== 'playing') return this.reject(member, 'phase_locked', `游戏未开始（${this.state.phase}）`, action.actionId);
    if (action.actorId !== member.entityId) {
      this.reject(member, 'actor_mismatch', '只能以自己的角色提交动作', action.actionId);
      return;
    }
    const entity = this.state.entities[member.entityId];
    if (!entity) {
      this.reject(member, 'unknown_actor', '角色不存在', action.actionId);
      return;
    }

    if (this.state.rules.mode === 'turn') {
      const current = this.state.turn.order[this.state.turn.index];
      if (current && current !== member.entityId) {
        const currentName = this.state.entities[current]?.name ?? '其他玩家';
        this.reject(
          member,
          'not_your_turn',
          `当前轮到 ${currentName}，你排在第 ${this.turnDistance(member.entityId)} 位`,
          action.actionId,
        );
        return;
      }
    }

    const beat = this.state.beat + 1;
    const windowMs = this.state.rules.mode === 'turn' ? 0 : this.state.rules.beatWindowMs;
    const queued = this.sequencer.submit(this.id, action, windowMs);
    safeSend(member, { type: 'action.accepted', actionId: action.actionId, beat });
    this.broadcast({ type: 'gm.busy', beat, queued: this.sequencer.queueSize(this.id) });
    this.telemetry?.record({ kind: 'action', roomId: this.id, actorId: action.actorId, purpose: member.ai ? 'ai-action' : 'player-action', actionKind: action.kind, intent: action.intent });
  }

  turnDistance(entityId) {
    const { order, index } = this.state.turn;
    const at = order.indexOf(entityId);
    if (at === -1) return order.length;
    return (at - index + order.length) % order.length;
  }

  move(member, toRegionId) {
    if (this.state.phase !== 'playing') return this.reject(member, 'phase_locked', `游戏未开始（${this.state.phase}）`);
    const entity = this.state.entities[member.entityId];
    if (!entity) return this.reject(member, 'unknown_actor', '角色不存在');
    const gate = canAct(entity);
    if (!gate.ok) return this.reject(member, gate.code, gate.reason);
    if (entity.status === 'incapacitated') {
      return this.reject(member, 'actor_incapacitated', '你处于濒死状态，无法移动');
    }
    const from = this.state.regions[entity.regionId];
    const to = this.state.regions[toRegionId];
    if (!to) return this.reject(member, 'unknown_region', `未知区域: ${toRegionId}`);
    if (!from.connectsTo.includes(toRegionId)) {
      const options = from.connectsTo.map((id) => this.state.regions[id]?.name ?? id).join('、');
      return this.reject(member, 'not_connected', `${from.name} 不与 ${to.name} 相邻，可前往：${options}`);
    }

    this.appendEvent({
      type: 'region.move',
      actorId: entity.id,
      regionId: from.id,
      audience: { kind: 'region', regionId: from.id },
      narration: { text: `${entity.name} 起身离开${from.name}，往${to.name}去了。` },
      cause: { from: from.id, to: to.id, phase: 'depart' },
    });
    this.appendEvent({
      type: 'region.move',
      actorId: entity.id,
      regionId: to.id,
      audience: { kind: 'region', regionId: to.id },
      patch: [{ op: 'set', path: `/entities/${entity.id}/regionId`, value: to.id }],
      narration: { text: `${entity.name} 从${from.name}走了进来。` },
      cause: { from: from.id, to: to.id, phase: 'arrive' },
    });
    this.advanceTurnIfNeeded();
  }

  hostPatch(member, payload) {
    if (member.role !== 'host') {
      return this.reject(member, 'host_only', '只有房主可以修改房间规则');
    }
    try {
      applyPatch(this.state, [{ op: payload.op, path: payload.path, value: payload.value }]);
    } catch (error) {
      const code = error instanceof PatchError ? error.code : 'patch_failed';
      return safeSend(member, {
        type: 'state.rejected',
        path: payload.path,
        code,
        reason: error.message,
      });
    }
    this.pushSnapshots();
    this.broadcast({ type: 'notice', level: 'info', text: `${member.name} 调整了房间规则` });
    this.broadcast({ type: 'turn.state', ...this.turnView() });
  }

  async resolveBeat(actions) {
    if (this.resolving) {
      this.queue.push(...actions);
      return;
    }
    this.resolving = true;
    try {
      this.state.beat += 1;
      const beat = this.state.beat;
      this.broadcast({ type: 'gm.busy', beat, queued: actions.length });

      const result = await arbitrateBatch({
        room: this,
        actions,
        llm: this.llm.role ? this.llm.role('narrator') : this.llm,
        budgetTokens: this.contextBudget,
      });
      log.info('room', `beat ${beat} 结算：模式=${result.mode} 组=${result.groups.length} 拒绝=${result.rejected.length}`);
      this.telemetry?.record({ kind: 'verdict', roomId: this.id, beat, mode: result.mode, groups: result.groups.length, rejected: result.rejected.length, narration: result.groups.map((g) => g.narration).filter(Boolean).join('\n') });

      for (const item of result.rejected) {
        const member = this.memberByEntity(item.action.actorId);
        if (member) this.reject(member, item.code, item.reason, item.action.actionId);
      }

      for (const group of result.groups) {
        const actionIds = group.actions.map((action) => action.actionId);
        const cause = {
          beat,
          actionIds,
          mode: result.mode,
          verdict: group.verdict,
          reason: group.reason,
          check: group.check,
          leaks: group.leaks,
        };
        const base = {
          type: 'action_resolved',
          actorId: group.actions[0].actorId,
          actors: [...new Set(group.actions.map((action) => action.actorId))],
          regionId: group.regionId,
          audience: group.audience ?? { kind: 'region', regionId: group.regionId },
          cause,
        };
        try {
          this.appendEvent({
            ...base,
            patch: group.patch,
            narration: { text: group.narration },
          });
        } catch (error) {
          this.appendEvent({
            ...base,
            patch: [],
            narration: {
              text: `${group.narration}（状态变更被拒绝：${error.message}）`,
            },
          });
        }
        this.commitEmerge(group);
        for (const action of group.actions) {
          const member = this.memberByEntity(action.actorId);
          if (!member) continue;
          if (group.verdict === 'reject') {
            this.reject(member, 'arbiter_rejected', group.reason || '仲裁拒绝', action.actionId);
          } else {
            safeSend(member, {
              type: 'action.accepted',
              actionId: action.actionId,
              beat,
              verdict: group.verdict,
              reason: group.reason,
            });
          }
        }
      }

      this.broadcast({ type: 'gm.busy', beat, queued: 0 });
      if (result.mode === 'rules-only') {
        this.broadcast({ type: 'notice', level: 'degraded', text: '本回合由规则裁决，叙事为模板生成' });
      }
      this.advanceTurnIfNeeded();
      void this.maybeAIAct(actions);
      this.maybeWorldRichness();
    } catch (error) {
      log.error('room', `beat 结算异常 ${this.id}: ${error?.stack ?? error}`);
      throw error;
    } finally {
      this.resolving = false;
      if (this.queue.length) {
        const queued = this.queue;
        this.queue = [];
        void this.resolveBeat(queued);
      }
    }
  }

  // 世界丰富化运行期（规则式即时，用户选择）：每 N 轮重算关系图 + 每 M 轮压缩故事摘要。
  // DOC-19 修正：世界叙事由 LLM 的 beat 叙事承载（区域法则已在 LLM 上下文），
  // 不再服务端注入静态 region desc 作为独立叙事事件（会刷屏重复）。
  maybeWorldRichness() {
    if (this.state.beat % RELATIONSHIP_EVERY === 0) this.recomputeRelationships();
    if (this.state.beat % SUMMARY_EVERY === 0) this.compressStory();
  }

  // 规则式关系图：按共同出现（同区域同 beat 事件 actor）次数定强度/标签。
  recomputeRelationships() {
    const entities = Object.values(this.state.entities);
    if (!entities.length) return;
    const cooccur = new Map();
    for (const e of this.log.events) {
      const actors = (e.actors ?? []).filter((id) => this.state.entities[id]);
      for (let i = 0; i < actors.length; i += 1) {
        for (let j = i + 1; j < actors.length; j += 1) {
          const key = [actors[i], actors[j]].sort().join('|');
          cooccur.set(key, (cooccur.get(key) || 0) + 1);
        }
      }
    }
    const rels = {};
    for (const a of entities) {
      const list = [];
      for (const b of entities) {
        if (a.id === b.id) continue;
        const co = cooccur.get([a.id, b.id].sort().join('|')) || 0;
        // 从未同场 = 无关联 = 不建立边（人脉图里两者不相连）
        if (!co) continue;
        const strength = Math.min(5, Math.floor(co / 2));
        const label = strength >= 3 ? '熟识' : strength >= 1 ? '相识' : '一面之缘';
        list.push({ targetId: b.id, label, strength, note: '', updatedBeat: this.state.beat });
      }
      rels[a.id] = list;
    }
    this.state.relationships = rels;
  }

  // 故事摘要压缩（规则式）：把旧事件沉淀进 storySummary，上下文只带摘要+近期事件。
  compressStory() {
    if (this.state.beat < 8) return;
    const events = this.log.events;
    if (events.length <= 12) return;
    const old = events.slice(0, events.length - 12);
    const lines = old.slice(-6).map((e) => e.narration?.text ?? `#${e.seq} ${e.type}`).filter(Boolean);
    if (!lines.length) return;
    this.state.storySummary.text = (this.state.storySummary.text ? `${this.state.storySummary.text}\n` : '') + lines.join('\n');
    this.state.storySummary.text = this.state.storySummary.text.slice(-2000);
    this.state.storySummary.fromSeq = old[old.length - 1]?.seq ?? this.state.storySummary.fromSeq;
    this.state.storySummary.beat = this.state.beat;
    this.scheduleSnapshot(true);
  }

  advanceTurnIfNeeded() {
    if (this.state.rules.mode !== 'turn') return;
    const { order } = this.state.turn;
    if (!order.length) return;
    let { index, round } = this.state.turn;
    for (let step = 0; step < order.length; step += 1) {
      index += 1;
      if (index >= order.length) {
        index = 0;
        round += 1;
      }
      const entity = this.state.entities[order[index]];
      if (entity && ACTIONABLE.has(entity.status)) break;
    }
    this.state.turn.index = index;
    this.state.turn.round = round;
    this.broadcast({ type: 'turn.state', ...this.turnView() });
  }
}

installLobby(Room); installEmerge(Room);
