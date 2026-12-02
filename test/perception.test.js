import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, createEntity } from '../server/state.js';
import { isVisible, knowledgeIntersection, findNarrationLeaks, projectStateForViewer } from '../server/perception.js';

function makeRoom() {
  const state = createRoomState('r_test');
  const alice = createEntity(state, { name: '爱丽丝' });
  const bob = createEntity(state, { name: '比尔' });
  return { state, alice, bob };
}

test('public 事件全房间可见，region 事件只看区域', () => {
  const { state, alice, bob } = makeRoom();
  state.entities[bob.id].regionId = 'cellar';
  const publicEvent = { audience: { kind: 'public' } };
  const hallEvent = { audience: { kind: 'region', regionId: 'hall' } };

  assert.equal(isVisible(publicEvent, { entityId: bob.id, role: 'player' }, state), true);
  assert.equal(isVisible(hallEvent, { entityId: alice.id, role: 'player' }, state), true);
  assert.equal(isVisible(hallEvent, { entityId: bob.id, role: 'player' }, state), false);
});

test('visibility.exclude 覆盖区域受众', () => {
  const { state, alice } = makeRoom();
  const event = {
    audience: { kind: 'region', regionId: 'hall' },
    visibility: { exclude: [alice.id] },
  };
  assert.equal(isVisible(event, { entityId: alice.id, role: 'player' }, state), false);
});

test('entities 与 secret 只对指定实体可见，gm 只看房主', () => {
  const { state, alice, bob } = makeRoom();
  const privateEvent = { audience: { kind: 'entities', entityIds: [bob.id] } };
  assert.equal(isVisible(privateEvent, { entityId: bob.id, role: 'player' }, state), true);
  assert.equal(isVisible(privateEvent, { entityId: alice.id, role: 'player' }, state), false);

  const gmEvent = { audience: { kind: 'gm' } };
  assert.equal(isVisible(gmEvent, { entityId: alice.id, role: 'player' }, state), false);
  assert.equal(isVisible(gmEvent, { entityId: alice.id, role: 'host' }, state), true);

  const secretEvent = { audience: { kind: 'secret', entityIds: [alice.id] } };
  assert.equal(isVisible(secretEvent, { entityId: alice.id, role: 'player' }, state), true);
  assert.equal(isVisible(secretEvent, { entityId: bob.id, role: 'player' }, state), false);
});

test('知识交集：秘密只在全员知情时共享', () => {
  const { state, alice, bob } = makeRoom();
  state.knowledge[alice.id].knownSecrets.push('s_dagger');
  state.knowledge[bob.id].knownSecrets.push('s_letter');

  const one = knowledgeIntersection(state, [alice.id]);
  assert.equal(one.secrets.has('s_dagger'), true);

  const both = knowledgeIntersection(state, [alice.id, bob.id]);
  assert.equal(both.secrets.has('s_dagger'), false);
  assert.equal(both.names.has('爱丽丝'), true);
});

test('泄漏检测：公共叙事出现未授权名字', () => {
  const { state, alice, bob } = makeRoom();
  state.entities[bob.id].flags.secret = true;
  const allowed = knowledgeIntersection(state, [alice.id]).names;
  assert.deepEqual(findNarrationLeaks('比尔从暗处走了出来。', allowed, state), ['比尔']);
  assert.deepEqual(findNarrationLeaks('爱丽丝站在原地。', allowed, state), []);
});

test('视角投影：秘密实体只对知情者与房主可见', () => {
  const { state, alice, bob } = makeRoom();
  state.entities[bob.id].flags.secret = true;

  const aliceView = projectStateForViewer(state, { entityId: alice.id, role: 'player' });
  assert.equal(aliceView.entities[bob.id], undefined);

  state.knowledge[alice.id].knownSecrets.push(bob.id);
  const aliceKnows = projectStateForViewer(state, { entityId: alice.id, role: 'player' });
  assert.ok(aliceKnows.entities[bob.id]);
  assert.equal(aliceKnows.entities[bob.id].flags.secret, undefined); // 非知情者不应看到 secret 标记本身

  const hostView = projectStateForViewer(state, { entityId: alice.id, role: 'host' });
  assert.ok(hostView.entities[bob.id]);
  assert.equal(hostView.entities[bob.id].flags.secret, true);

  const selfView = projectStateForViewer(state, { entityId: bob.id, role: 'player' });
  assert.ok(selfView.entities[bob.id]);
});

