// 连接管理与房间路由。单个进程同时承载 static / ws / state / llm（DOC-03 3.1）。
import { randomBytes } from 'node:crypto';
import { Room, RoomError } from './room.js';
import { Sequencer } from './sequencer.js';
import { parseClientMessage, ProtocolError } from './protocol.js';
import { RateLimiter } from './ratelimit.js';
import { log } from './logger.js';

const MAX_ROOMS = 8;

export class Hub {
  constructor({ llm = null, narratorPresets = null, worldTemplates = null, telemetry = null, roomToken = '', defaultRoomId = 'r_tavern', beatWindowMs = 1200, contextBudget = 3000, helloTimeoutMs = 10000, rateLimit = null, persistence = null }) {
    this.llm = llm;
    this.narratorPresets = narratorPresets;
    this.worldTemplates = worldTemplates;
    this.telemetry = telemetry;
    this.roomToken = roomToken;
    this.defaultRoomId = defaultRoomId;
    this.beatWindowMs = beatWindowMs;
    this.contextBudget = contextBudget;
    this.helloTimeoutMs = helloTimeoutMs;
    this.rateLimit = rateLimit;
    this.persistence = persistence;
    this.rooms = new Map();
    this.clients = new Set();
    this.restores = new Map(); // roomId -> { snapshot, recent }（启动时预载，getRoom 同步恢复）
    this.sequencer = new Sequencer({
      onBeat: (roomId, actions) => {
        const room = this.rooms.get(roomId);
        if (room) return room.resolveBeat(actions);
        return undefined;
      },
    });
    this.heartbeatTimer = null;
  }

  // 启动恢复：预载所有房间快照与最近审计事件，getRoom 保持同步（DOC-03 3.3）。
  async init() {
    if (!this.persistence) return;
    await this.persistence.init();
    this.restores.clear();
    for (const roomId of await this.persistence.listRoomIds()) {
      const snapshot = await this.persistence.loadSnapshot(roomId);
      if (!snapshot) continue;
      const recent = await this.persistence.readLog(roomId);
      this.restores.set(roomId, { snapshot, recent });
    }
  }

  getRoom(roomId) {
    const existing = this.rooms.get(roomId);
    if (existing) return existing;
    if (this.rooms.size >= MAX_ROOMS) throw new ProtocolError('too_many_rooms', '服务器房间数已达上限');
    const room = new Room({
      id: roomId,
      token: roomId === this.defaultRoomId ? this.roomToken : '',
      llm: this.llm,
      narratorPresets: this.narratorPresets,
      worldTemplates: this.worldTemplates,
      telemetry: this.telemetry,
      beatWindowMs: this.beatWindowMs,
      contextBudget: this.contextBudget,
      sequencer: this.sequencer,
      persistence: this.persistence,
      snapshotIntervalMs: this.persistence?.snapshotIntervalMs ?? 30000,
    });
    const restore = this.restores.get(roomId);
    if (restore?.snapshot) {
      room.restoreFrom(restore.snapshot, restore.recent);
      log.info('hub', `恢复房间 ${roomId}：${room.members.size} 成员、seq ${room.state.seq}`);
      // 属性模板若在生成中崩溃而未落盘，恢复后重新生成（保证可玩）
      if (room.state.worldview && !room.state.worldview.attributes) {
        void room.ensureAttributeTemplate();
      }
    } else {
      log.info('hub', `创建房间 ${roomId}`);
    }
    this.rooms.set(roomId, room);
    // 新房间或恢复后的房间都要落一次盘，保证重启时快照存在
    room.snapshotDirty = true;
    void room.flushSnapshot();
    return room;
  }

  join(ctx, payload) {
    const room = this.getRoom(payload.roomId);
    if (room.token && payload.token !== room.token) {
      throw new ProtocolError('bad_room_token', '房间口令不正确');
    }
    const sessionId = payload.sessionId || `s_${randomBytes(9).toString('hex')}`;
    const { member, resumed } = room.addMember({ sessionId, name: payload.name, card: payload.card });

    const previous = ctx.member;
    if (previous && previous !== member) {
      previous.send = () => {};
      previous.online = false;
    }

    ctx.room = room;
    ctx.member = member;
    ctx.helloDone = true;
    member.send = (message) => ctx.send(message);

    ctx.send(room.welcomeMessage(member));
    room.ensureOpeningScene();
    // M8：新成员初始拿到完整准备大厅视图（phase + 世界观 + 成员就绪）
    ctx.send(room.phaseView());
    if (resumed) {
      ctx.send({ type: 'notice', level: 'info', text: '已恢复此前的角色席位' });
    }
    log.info('hub', `成员${resumed ? '恢复' : '加入'} ${room.id}：${member.name}(${member.entityId}) 角色=${member.role} 在线=${room.memberCount}`);
  }

  drop(ctx) {
    if (ctx.closed) return;
    ctx.closed = true;
    if (this.clients.has(ctx)) this.clients.delete(ctx);
    if (ctx.timer) clearTimeout(ctx.timer);
    if (ctx.room && ctx.member) {
      log.info('hub', `成员离开 ${ctx.room.id}：${ctx.member.name}(${ctx.member.entityId})`);
      ctx.room.removeMember(ctx.member);
    }
  }

  async dispatch(ctx, raw) {
    const message = parseClientMessage(raw);
    if (!ctx.helloDone) {
      if (message.type !== 'hello') throw new ProtocolError('hello_required', '请先发送 hello 完成握手');
      this.join(ctx, message.payload);
      return;
    }
    switch (message.type) {
      case 'hello':
        throw new ProtocolError('already_joined', '本连接已完成握手');
      case 'resume':
        ctx.room.resume(ctx.member, message.payload.lastSeq);
        return;
      case 'action.submit':
        await ctx.room.submitAction(ctx.member, message.payload);
        return;
      case 'region.move':
        ctx.room.move(ctx.member, message.payload.toRegionId);
        return;
      case 'state.patch':
        ctx.room.hostPatch(ctx.member, message.payload);
        return;
      case 'worldview.set':
        await ctx.room.setWorldview(ctx.member, message.payload.card);
        return;
      case 'worldview.preset':
        ctx.room.applyWorldviewPreset(ctx.member, message.payload.presetId);
        return;
      case 'worldbook.generate':
        await ctx.room.generateWorldbookFromText(ctx.member, message.payload.text);
        return;
      case 'worldbook.get':
        ctx.room.worldbookGet(ctx.member);
        return;
      case 'worldbook.set':
        ctx.room.worldbookSet(ctx.member, message.payload);
        return;
      case 'world.templates':
        ctx.room.worldTemplatesList(ctx.member);
        return;
      case 'world.save':
        ctx.room.saveWorldTemplate(ctx.member, message.payload.name);
        return;
      case 'world.apply':
        ctx.room.applyWorldTemplate(ctx.member, message.payload.templateId);
        return;
      case 'world.delete':
        ctx.room.deleteWorldTemplate(ctx.member, message.payload.templateId);
        return;
      case 'member.prepare':
        ctx.room.prepare(ctx.member);
        return;
      case 'role.create':
        ctx.room.createRole(ctx.member, message.payload);
        return;
      case 'game.start':
        ctx.room.tryStart(ctx.member);
        return;
      case 'game.end':
        ctx.room.endGame(ctx.member, message.payload.reason);
        return;
      case 'game.restart':
        ctx.room.restartGame(ctx.member);
        return;
      case 'aiMate.add':
        {
          const res = ctx.room.addAIMate(ctx.member, message.payload?.personality);
          if (res?.error) ctx.send({ type: 'error', code: res.error, message: res.reason || res.error });
          else ctx.send({ type: 'notice', level: 'info', text: 'AI 队友已加入房间' });
        }
        return;
      case 'ping':
        ctx.send({ type: 'pong', t: message.payload.t });
        return;
      default:
        throw new ProtocolError('unknown_type', `未知消息类型: ${message.type}`);
    }
  }

  handleConnection(conn) {
    const ctx = {
      conn,
      room: null,
      member: null,
      helloDone: false,
      closed: false,
      timer: null,
      limiter: new RateLimiter(this.rateLimit ?? {}),
      send: (message) => {
        if (!conn.writable) return;
        conn.send(JSON.stringify(message));
      },
    };
    this.clients.add(ctx);

    ctx.timer = setTimeout(() => {
      if (!ctx.helloDone) {
        ctx.send({ type: 'error', code: 'hello_timeout', message: '握手超时' });
        conn.close(1008);
      }
    }, this.helloTimeoutMs);
    if (typeof ctx.timer.unref === 'function') ctx.timer.unref();

    conn.on('message', (raw) => {
      if (!ctx.limiter.allow()) {
        ctx.send({ type: 'error', code: 'rate_limited', message: '消息过于频繁，请稍候' });
        if (ctx.limiter.shouldClose) conn.close(1008);
        return;
      }
      this.dispatch(ctx, raw).catch((error) => {
        if (error instanceof ProtocolError || error instanceof RoomError) {
          log.warn('hub', `${error.code}: ${error.message}`);
          ctx.send({ type: 'error', code: error.code, message: error.message });
          if (error.code === 'bad_room_token' || error.code === 'hello_required') conn.close(1008);
          return;
        }
        log.error('hub', `处理消息失败: ${error?.stack ?? error}`);
        ctx.send({ type: 'error', code: 'server_error', message: '服务器处理失败' });
      });
    });
    conn.on('close', () => this.drop(ctx));
    return ctx;
  }

  startHeartbeat(intervalMs = 30000) {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      for (const ctx of this.clients) {
        if (!ctx.conn.alive) {
          ctx.conn.terminate();
          this.drop(ctx);
          continue;
        }
        ctx.conn.alive = false;
        ctx.conn.ping();
      }
    }, intervalMs);
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref();
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  async close() {
    this.stopHeartbeat();
    this.sequencer.cancelAll();
    for (const ctx of this.clients) {
      ctx.conn.close(1001);
    }
    this.clients.clear();
    // 关闭前把每个房间的最后状态落盘
    const flushes = [];
    for (const room of this.rooms.values()) flushes.push(room.stop());
    this.rooms.clear();
    await Promise.allSettled(flushes);
    log.info('hub', '服务器关闭，所有房间已落盘');
  }

  // 大厅列表：活动房间（内存，含在线数）+ 已持久化但尚未点开的房间（restores，重启后仍可见）。脱敏。
  listRooms() {
    const out = [];
    const seen = new Set();
    for (const room of this.rooms.values()) {
      out.push(room.summary());
      seen.add(room.id);
    }
    for (const [roomId, restore] of this.restores) {
      if (seen.has(roomId)) continue;
      const state = restore?.snapshot?.state ?? {};
      const members = restore?.snapshot?.members ?? [];
      out.push({
        id: roomId,
        name: state.worldview?.name || '未命名酒馆',
        phase: state.phase ?? 'lobby',
        mode: state.rules?.mode ?? 'free',
        online: 0,
        total: members.length,
        hostOnline: false,
        seq: state.seq ?? 0,
        locked: false,
      });
    }
    // 热局优先：在线 > 成员数 > 最新 seq
    out.sort((a, b) => b.online - a.online || b.total - a.total || b.seq - a.seq);
    return out;
  }

  stats() {
    return {
      rooms: [...this.rooms.values()].map((room) => ({
        id: room.id,
        online: room.memberCount,
        seq: room.state.seq,
        beat: room.state.beat,
        mode: room.state.rules.mode,
      })),
      clients: this.clients.size,
    };
  }
}
