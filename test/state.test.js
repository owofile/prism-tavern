import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, createEntity, applyPatch, parsePointer, publicView, PatchError, migrateWorldState } from '../server/state.js';

function makeRoom() {
  const state = createRoomState('r_test');
  const alice = createEntity(state, { name: '爱丽丝' });
  const bob = createEntity(state, { name: '比尔' });
  return { state, alice, bob };
}

test('patch: set 合法区域与状态', () => {
  const { state, alice } = makeRoom();
  applyPatch(state, [
    { op: 'set', path: `/entities/${alice.id}/regionId`, value: 'cellar' },
    { op: 'set', path: `/entities/${alice.id}/status`, value: 'incapacitated' },
  ]);
  assert.equal(state.entities[alice.id].regionId, 'cellar');
  assert.equal(state.entities[alice.id].status, 'incapacitated');
});

test('patch: 未知区域被拒绝', () => {
  const { state, alice } = makeRoom();
  assert.throws(
    () => applyPatch(state, [{ op: 'set', path: `/entities/${alice.id}/regionId`, value: 'moon' }]),
    (error) => error instanceof PatchError && error.code === 'unknown-region',
  );
});

test('patch: 非法状态被拒绝', () => {
  const { state, alice } = makeRoom();
  assert.throws(
    () => applyPatch(state, [{ op: 'set', path: `/entities/${alice.id}/status`, value: 'zombie' }]),
    (error) => error.code === 'bad-value',
  );
});

test('patch: 生命越界触发不变量', () => {
  const { state, alice } = makeRoom();
  assert.throws(
    () => applyPatch(state, [{ op: 'set', path: `/entities/${alice.id}/attrs/hp`, value: 999 }]),
    (error) => error.code === 'invariant',
  );
});

test('patch: add 对数值字段是增量语义', () => {
  const { state, bob } = makeRoom();
  applyPatch(state, [{ op: 'add', path: `/entities/${bob.id}/attrs/hp`, value: -8 }]);
  assert.equal(state.entities[bob.id].attrs.hp, 22);
});

test('patch: inventory 追加去重', () => {
  const { state, bob } = makeRoom();
  applyPatch(state, [
    { op: 'add', path: `/entities/${bob.id}/inventory`, value: 'i_rope' },
    { op: 'add', path: `/entities/${bob.id}/inventory`, value: 'i_rope' },
  ]);
  assert.deepEqual(state.entities[bob.id].inventory, ['i_rope']);
});

test('patch: 白名单外的路径被拒绝', () => {
  const { state } = makeRoom();
  assert.throws(
    () => applyPatch(state, [{ op: 'set', path: '/knowledge/e_x/knownSecrets', value: [] }]),
    (error) => error.code === 'path-forbidden',
  );
  assert.throws(
    () => applyPatch(state, [{ op: 'set', path: '/entities/e_missing/status', value: 'dead' }]),
    (error) => error.code === 'unknown-entity' || error.code === 'path-depth',
  );
});

test('规则字段校验', () => {
  const { state } = makeRoom();
  assert.throws(
    () => applyPatch(state, [{ op: 'set', path: '/rules/mode', value: 'weird' }]),
    (error) => error.code === 'bad-value',
  );
  assert.throws(
    () => applyPatch(state, [{ op: 'set', path: '/rules/beatWindowMs', value: 5 }]),
    (error) => error.code === 'bad-value',
  );
  applyPatch(state, [
    { op: 'set', path: '/rules/mode', value: 'turn' },
    { op: 'set', path: '/rules/allowPvp', value: true },
  ]);
  assert.equal(state.rules.mode, 'turn');
  assert.equal(state.rules.allowPvp, true);
});

test('parsePointer 转义与非法输入', () => {
  assert.deepEqual(parsePointer('/entities/e_1/attrs/hp'), ['entities', 'e_1', 'attrs', 'hp']);
  assert.deepEqual(parsePointer('/entities/e%201/name'), ['entities', 'e 1', 'name']);
  assert.throws(() => parsePointer('entities/e_1'), (error) => error.code === 'bad-pointer');
});

test('publicView 不下发 knowledge', () => {
  const { state } = makeRoom();
  const view = publicView(state);
  assert.equal(view.knowledge, undefined);
  assert.ok(view.entities);
  assert.ok(view.regions.hall);
});

test('migrateWorldState：清理早期硬编码"老酒保"及其记忆/关系残留', () => {
  const state = createRoomState('r_old');
  const barkeep = createEntity(state, { name: '老酒保', kind: 'npc' });
  const alice = createEntity(state, { name: '爱丽丝' });
  state.memories[barkeep.id] = [{ id: 'm1', category: 'fact', text: '老酒保的秘密', tags: [], beat: 1 }];
  state.relationships[barkeep.id] = [{ targetId: alice.id, label: '熟人', strength: 3, note: '', updatedBeat: 1 }];
  state.relationships[alice.id] = [{ targetId: barkeep.id, label: '常客', strength: 2, note: '', updatedBeat: 1 }];

  migrateWorldState(state);

  assert.equal(state.entities[barkeep.id], undefined, '非世界书的老酒保应被清除');
  assert.equal(state.memories[barkeep.id], undefined, '其记忆档案应一并清除');
  assert.deepEqual(state.relationships[barkeep.id], undefined, '其关系记录应一并清除');
  assert.ok(state.entities[alice.id], '其他玩家不受影响');
  assert.equal(state.relationships[alice.id][0].targetId, barkeep.id, '对方留下的关系边保留原样（目标已不存在时由前端/上下文侧容错）');
});

test('migrateWorldState：世界书生成的 NPC（flags.wb）不清理', () => {
  const state = createRoomState('r_wb');
  const keep = createEntity(state, { name: '老酒保', kind: 'npc', flags: { wb: true } });
  migrateWorldState(state);
  assert.ok(state.entities[keep.id], '世界书来源的老酒保属于玩家自定义世界观，应保留');
});

test('migrateWorldState：startRegion 指向不存在区域时回落到首个区域', () => {
  const state = createRoomState('r_bad');
  state.startRegion = 'moon';
  migrateWorldState(state);
  assert.ok(Object.keys(state.regions).includes(state.startRegion), 'startRegion 必须指向真实存在的区域');
});
