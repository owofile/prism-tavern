import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';

class Client {
  constructor(ws) {
    this.ws = ws;
    this.queue = [];
    this.waiters = [];
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      const waiterIndex = this.waiters.findIndex((waiter) => waiter.match(message));
      if (waiterIndex >= 0) {
        const [waiter] = this.waiters.splice(waiterIndex, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
        return;
      }
      this.queue.push(message);
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Client(ws)));
      ws.addEventListener('error', () => reject(new Error('ws connect failed')));
    });
  }

  send(payload) {
    this.ws.send(JSON.stringify(payload));
  }

  waitFor(type, predicate = () => true, timeout = 4000) {
    const match = (message) => message.type === type && predicate(message);
    const found = this.queue.findIndex(match);
    if (found >= 0) return Promise.resolve(this.queue.splice(found, 1)[0]);

    return new Promise((resolve, reject) => {
      const waiter = {
        match,
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((item) => item !== waiter);
          reject(new Error(`timeout waiting for ${type}`));
        }, timeout),
      };
      this.waiters.push(waiter);
    });
  }

  async join(roomId, name, sessionId, token = '') {
    this.send({ type: 'hello', roomId, name, sessionId, token });
    const welcome = await this.waitFor('welcome');
    this.send({ type: 'resume', lastSeq: 0 });
    return welcome;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('M2：两名玩家握手、动作合并、seq 一致、区域隔离', async (t) => {
  const app = await createApp({ port: 0, host: '127.0.0.1', beatWindowMs: 100 });
  t.after(() => app.close());
  const url = `ws://127.0.0.1:${app.port}/ws`;

  const a = await Client.connect(url);
  const b = await Client.connect(url);
  t.after(() => {
    a.close();
    b.close();
  });

  const welcomeA = await a.join('r_itest', '爱丽丝', 'session-aaaa-1');
  const welcomeB = await b.join('r_itest', '比尔', 'session-bbbb-2');

  assert.equal(welcomeA.you.role, 'host');
  assert.equal(welcomeB.you.role, 'player');
  assert.equal(welcomeA.roomId, 'r_itest');
  assert.ok(welcomeA.snapshot.entities[welcomeA.you.entityId]);

  // 测试前置：直接进入 playing（等价于已通过 tryStart），聚焦仲裁/seq/隔离回归
  app.hub.rooms.get('r_itest').state.phase = 'playing';

  await a.waitFor('presence', (message) => message.members.length === 2);

  a.send({
    type: 'action.submit',
    actionId: 'ac_alpha',
    actorId: welcomeA.you.entityId,
    kind: 'speak',
    intent: '我向酒保打听刚才那伙人的去向',
    targets: [],
  });

  const accepted = await a.waitFor('action.accepted');
  assert.equal(accepted.beat, 1);

  const eventA = await a.waitFor('event', (message) => message.event?.type === 'action_resolved');
  const eventB = await b.waitFor('event', (message) => message.event?.type === 'action_resolved');

  assert.equal(eventA.seq, eventB.seq);
  assert.ok(eventA.event.narration.text.includes('爱丽丝'));
  assert.equal(eventA.event.cause.mode, 'rules-only');
  assert.ok(eventA.seq > 1);

  // 重连续传：从 0 重放，能看到此前的事件且不崩
  b.send({ type: 'resume', lastSeq: 0 });
  const replay = await b.waitFor('event', (message) => message.seq >= 1);
  assert.ok(replay.seq >= 1);

  // 区域隔离：A 移动到酒窖后，B 在大厅的动作不应投递给 A
  a.send({ type: 'region.move', toRegionId: 'cellar' });
  await a.waitFor(
    'event',
    (message) => message.event?.type === 'region.move' && message.event?.cause?.phase === 'arrive',
  );
  await b.waitFor(
    'event',
    (message) => message.event?.type === 'region.move' && message.event?.cause?.phase === 'depart',
  );

  const lastSeq = Math.max(...a.queue.map((message) => message.seq ?? 0), 0);
  b.send({
    type: 'action.submit',
    actionId: 'ac_beta',
    actorId: welcomeB.you.entityId,
    kind: 'speak',
    intent: '我低声对空杯子说了一句话',
    targets: [],
  });
  const hallEvent = await b.waitFor(
    'event',
    (message) => message.event?.type === 'action_resolved' && message.seq > lastSeq,
  );
  await sleep(300);

  const leaked = a.queue.filter(
    (message) => message.type === 'event' && message.event?.cause?.actionIds?.includes('ac_beta'),
  );
  assert.equal(leaked.length, 0);
  assert.ok(hallEvent.event.narration.text.length > 0);
});

test('M2：缺口超出缓冲时下发快照，房间统计可用', async (t) => {
  const app = await createApp({ port: 0, host: '127.0.0.1', beatWindowMs: 80 });
  t.after(() => app.close());
  const url = `ws://127.0.0.1:${app.port}/ws`;

  const a = await Client.connect(url);
  t.after(() => a.close());
  const welcome = await a.join('r_snaptest', '独行者', 'session-cccc-3');

  const room = app.hub.rooms.get('r_snaptest');
  for (let i = 0; i < 5; i += 1) {
    room.appendEvent({
      type: 'system.note',
      regionId: 'hall',
      audience: { kind: 'public' },
      narration: { text: `静默事件 ${i}` },
    });
  }
  room.log.bufferLimit = 2; // 模拟缓冲区收缩，触发快照路径
  for (let i = 5; i < 8; i += 1) {
    room.appendEvent({
      type: 'system.note',
      regionId: 'hall',
      audience: { kind: 'public' },
      narration: { text: `静默事件 ${i}` },
    });
  }
  a.send({ type: 'resume', lastSeq: 0 });
  const snapshot = await a.waitFor('snapshot', (message) => message.seq >= 8);
  assert.ok(snapshot.state.entities[welcome.you.entityId]);

  const health = await fetch(`http://127.0.0.1:${app.port}/api/health`).then((res) => res.json());
  assert.equal(health.ok, true);
  assert.equal(health.rooms[0].id, 'r_snaptest');
});
