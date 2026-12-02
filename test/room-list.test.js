// 房间大厅列表：活动房间摘要、持久化未加载房间、故事名、脱敏、去重、排序、locked。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../server/hub.js';
import { createRoomState } from '../server/state.js';

function mkHub(opts = {}) {
  return new Hub({ defaultRoomId: 'r_tavern', roomToken: '', beatWindowMs: 1200, ...opts });
}

test('listRooms 汇总活动房间：在线/总数/房主在线/默认名/阶段', async () => {
  const hub = mkHub();
  const room = hub.getRoom('r_a');
  room.addMember({ sessionId: 's1', name: 'A' });
  room.addMember({ sessionId: 's2', name: 'B' });
  const a = hub.listRooms().find((r) => r.id === 'r_a');
  assert.equal(a.name, '未命名酒馆');
  assert.equal(a.online, 2);
  assert.equal(a.total, 2);
  assert.equal(a.hostOnline, true);
  assert.equal(a.phase, 'lobby');
  assert.equal(a.locked, false);
  await hub.close();
});

test('listRooms 含持久化未加载房间，故事名取自世界观', async () => {
  const hub = mkHub();
  hub.restores.set('r_b', {
    snapshot: {
      state: { phase: 'playing', seq: 7, rules: { mode: 'free' }, worldview: { name: '裂隙之镇' } },
      members: [{ role: 'host' }],
    },
  });
  const b = hub.listRooms().find((r) => r.id === 'r_b');
  assert.equal(b.name, '裂隙之镇');
  assert.equal(b.phase, 'playing');
  assert.equal(b.online, 0);
  assert.equal(b.total, 1);
  await hub.close();
});

test('listRooms 活动房间覆盖同名 restores 不重复，locked 反映口令', async () => {
  const hub = mkHub({ roomToken: 'tk', defaultRoomId: 'r_tavern' });
  hub.restores.set('r_tavern', { snapshot: { state: createRoomState('r_tavern'), members: [] } });
  hub.getRoom('r_tavern');
  const list = hub.listRooms().filter((r) => r.id === 'r_tavern');
  assert.equal(list.length, 1, '同 id 不重复');
  assert.equal(list[0].locked, true, '默认房设 token → locked');
  await hub.close();
});

test('listRooms 排序：在线人数优先', async () => {
  const hub = mkHub();
  hub.restores.set('r_idle', { snapshot: { state: { seq: 1, rules: { mode: 'free' } }, members: [{}, {}, {}] } });
  const active = hub.getRoom('r_hot');
  active.addMember({ sessionId: 'h', name: 'H' });
  const list = hub.listRooms();
  assert.equal(list[0].id, 'r_hot', '在线房间排在前');
  await hub.close();
});

test('listRooms 摘要不外泄敏感字段（无 token/sessionId/card）', async () => {
  const hub = mkHub({ roomToken: 'tk', defaultRoomId: 'r_tavern' });
  const room = hub.getRoom('r_tavern');
  room.addMember({ sessionId: 'secret-session', name: 'A' });
  for (const r of hub.listRooms()) {
    const keys = Object.keys(r);
    assert.ok(!keys.includes('token'));
    assert.ok(!keys.includes('sessionId'));
    assert.ok(!keys.includes('card'));
    for (const k of keys) assert.ok(!/session/i.test(k));
  }
  await hub.close();
});
