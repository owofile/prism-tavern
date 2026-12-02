// M7 审计与备份：Persistence 文件 I/O、Room 快照/恢复、Hub 重启恢复。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Persistence } from '../server/persistence.js';
import { Room } from '../server/room.js';
import { Hub } from '../server/hub.js';
import { Sequencer } from '../server/sequencer.js';

async function tmpDir() {
  return mkdtemp(join(tmpdir(), 'prism-tavern-'));
}

test('Persistence：审计 JSONL 追加读回、快照写读', async () => {
  const dir = await tmpDir();
  const p = new Persistence({ dir, snapshotIntervalMs: 100000 });
  await p.init();

  await p.appendEvent('r_x', { type: 'member_joined', seq: 1, narration: { text: 'a' } });
  await p.appendEvent('r_x', { type: 'action_resolved', seq: 2, patch: [] });
  const log = await p.readLog('r_x');
  assert.equal(log.length, 2);
  assert.equal(log[0].seq, 1);
  assert.equal(log[1].seq, 2);

  await p.writeSnapshot('r_x', { version: 1, state: { seq: 2 }, members: [] });
  const snap = await p.loadSnapshot('r_x');
  assert.equal(snap.state.seq, 2);

  await rm(dir, { recursive: true, force: true });
});

test('Persistence：审计日志超阈值轮转，保留最近 rotation 个', async () => {
  const dir = await tmpDir();
  const p = new Persistence({ dir, maxLogBytes: 16, rotation: 2 });
  await p.init();
  for (let i = 0; i < 6; i += 1) await p.appendEvent('r_y', { seq: i });
  const names = (await readdir(join(dir, 'r_y'))).filter((name) => name.endsWith('.jsonl'));
  // 当前文件 + 至多 rotation 个轮转文件
  assert.ok(names.length <= 3, `rotation 后残留 ${names.length} 个 jsonl`);
  await rm(dir, { recursive: true, force: true });
});

test('Room：snapshotPayload 含 state/members/cards，restoreFrom 重建并可继续', () => {
  const room = new Room({ id: 'r_z' });
  const { member } = room.addMember({ sessionId: 's1', name: '爱丽丝' });
  room.cards.set(member.entityId, { spec: 'chara_card_v2', name: '爱丽丝', worldbook: [] });
  room.appendEvent({
    type: 'member_joined',
    actorId: member.entityId,
    regionId: 'hall',
    audience: { kind: 'public' },
    narration: { text: '进门' },
    cause: { mode: 'presence' },
  });

  const payload = room.snapshotPayload();
  assert.equal(payload.state.seq, 2);
  assert.equal(payload.members.length, 1);
  assert.ok(payload.cards[member.entityId]);
  assert.ok(payload.state.entities[member.entityId]);

  // 恢复到一个新房间：成员离线、真值/角色卡/seq 完整
  const room2 = new Room({ id: 'r_z' });
  assert.equal(room2.restoreFrom(payload), true);
  assert.equal(room2.state.seq, 2);
  assert.equal(room2.members.size, 1);
  const restored = room2.members.get('s1');
  assert.equal(restored.entityId, member.entityId);
  assert.equal(restored.online, false);
  assert.ok(room2.cards.has(member.entityId));
  assert.ok(room2.state.entities[member.entityId]);
  assert.equal(room2.state.entities[member.entityId].kind, 'player', '恢复玩家实体');
  assert.ok(room2.state.regions[room2.state.startRegion], '恢复含 startRegion');

  // 恢复后继续追加事件，seq 单调不重叠
  room2.addMember({ sessionId: 's1', name: '爱丽丝' });
  const next = room2.appendEvent({
    type: 'action_resolved',
    actorId: member.entityId,
    regionId: 'hall',
    audience: { kind: 'public' },
    narration: { text: '继续' },
    cause: { mode: 'rules-only' },
  });
  assert.equal(next.seq, 3);
});

test('Hub：重启后 getRoom 恢复成员与状态', async () => {
  const dir = await tmpDir();
  const p = new Persistence({ dir, snapshotIntervalMs: 100000 });
  await p.init();

  const hub1 = new Hub({ persistence: p });
  await hub1.init();
  const room1 = hub1.getRoom('r_hub');
  const { member } = room1.addMember({ sessionId: 's1', name: '爱丽丝' });
  room1.appendEvent({
    type: 'member_joined',
    actorId: member.entityId,
    regionId: 'hall',
    audience: { kind: 'public' },
    narration: { text: '进门' },
    cause: { mode: 'presence' },
  });
  await room1.flushSnapshot(); // 落盘

  // 模拟进程重启：新 Hub 从同一数据目录恢复
  const hub2 = new Hub({ persistence: new Persistence({ dir, snapshotIntervalMs: 100000 }) });
  await hub2.init();
  const room2 = hub2.getRoom('r_hub');
  assert.equal(room2.members.size, 1);
  const restored = room2.members.get('s1');
  assert.ok(restored);
  assert.equal(restored.name, '爱丽丝');
  assert.equal(restored.online, false); // 恢复后离线，等待重连
  assert.ok(room2.state.entities[restored.entityId]);

  await hub2.close();
  await rm(dir, { recursive: true, force: true });
});

test('Room：无 persistence 时不写盘，close 安全', async () => {
  const room = new Room({ id: 'r_noop', sequencer: new Sequencer({}) });
  room.addMember({ sessionId: 's1', name: '甲' });
  await room.stop();
  assert.equal(room.members.size, 1);
});
