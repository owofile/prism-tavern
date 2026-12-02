// TASK-03：移动对话化 + 地图纯展示。
// 覆盖：目的地解析（相邻约束）、硬规则门、AI 瞬移拦截、降级叙事标记、rules-only 落地补丁。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, createEntity } from '../server/state.js';
import { EventLog } from '../server/log.js';
import {
  resolveMoveTarget,
  hardRules,
  sanitizePatch,
  arbitrateBatch,
} from '../server/arbiter.js';
import { templateNarration } from '../server/narrator.js';

function makeRoom() {
  const state = createRoomState('r_move');
  const alice = createEntity(state, { name: '爱丽丝' });
  return { state, alice };
}

function moveAction(actor, intent) {
  return {
    actionId: 'ac_move',
    actorId: actor.id,
    kind: 'move',
    intent,
    targets: [],
  };
}

test('目的地解析：按区域名匹配到相邻区域', () => {
  const { state, alice } = makeRoom();
  const result = resolveMoveTarget('我前往地下区域看看', state.regions, alice.regionId);
  assert.equal(result.ok, true);
  assert.equal(result.toId, 'cellar');
  assert.equal(result.toName, '地下区域');
});

test('目的地解析：按区域 id 匹配', () => {
  const { state, alice } = makeRoom();
  const result = resolveMoveTarget('去 cellar 那边', state.regions, alice.regionId);
  assert.equal(result.ok, true);
  assert.equal(result.toId, 'cellar');
});

test('目的地解析：非相邻区域解析不到（防瞬移）', () => {
  const { state, alice } = makeRoom();
  // vault 与 hall 不相邻
  const result = resolveMoveTarget('我直奔深处区域', state.regions, alice.regionId);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'move_no_target');
});

test('目的地解析：无明确目的地时给出可前往列表', () => {
  const { state, alice } = makeRoom();
  const result = resolveMoveTarget('我先打个盹', state.regions, alice.regionId);
  assert.equal(result.ok, false);
  assert.match(result.reason, /可前往：/);
});

test('硬规则：move 合法时暂存 _move 供裁决注入补丁', () => {
  const { state, alice } = makeRoom();
  const action = moveAction(alice, '前往地下区域');
  const result = hardRules({ state, action });
  assert.equal(result.ok, true);
  assert.equal(action._move?.toId, 'cellar');
});

test('硬规则：死亡角色不能移动', () => {
  const { state, alice } = makeRoom();
  state.entities[alice.id].status = 'dead';
  const result = hardRules({ state, action: moveAction(alice, '前往地下区域') });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'actor_dead');
});

test('补丁清洗：非相邻区域变更被丢弃（AI 不能瞬移）', () => {
  const { state, alice } = makeRoom();
  const result = sanitizePatch(
    [{ op: 'set', path: `/entities/${alice.id}/regionId`, value: 'vault' }],
    state,
  );
  assert.equal(result.patch.length, 0);
  assert.equal(result.dropped.length, 1);
});

test('补丁清洗：相邻区域变更被保留', () => {
  const { state, alice } = makeRoom();
  const result = sanitizePatch(
    [{ op: 'set', path: `/entities/${alice.id}/regionId`, value: 'cellar' }],
    state,
  );
  assert.equal(result.patch.length, 1);
  assert.equal(result.dropped.length, 0);
});

test('降级叙事：move 输出 [位置] 标记供前端更新地图', () => {
  const { state, alice } = makeRoom();
  const action = moveAction(alice, '前往地下区域');
  hardRules({ state, action });
  const text = templateNarration([action], state);
  assert.match(text, /\[位置\]cellar/);
  assert.match(text, /地下区域/);
});

test('rules-only 结算：移动确定性落地且叙事含 [位置] 标记', async () => {
  const { state, alice } = makeRoom();
  const room = {
    id: 'r_move',
    state,
    log: new EventLog(),
    memberByEntity: () => ({ role: 'host' }),
    narratorPresets: { enabledPresets: () => [] },
  };
  const action = moveAction(alice, '前往地下区域');
  const result = await arbitrateBatch({ room, actions: [action], llm: null, budgetTokens: 3000 });
  assert.equal(result.mode, 'rules-only');
  assert.equal(result.groups.length, 1);
  const group = result.groups[0];
  assert.equal(group.verdict, 'allow');
  assert.match(group.narration, /\[位置\]cellar/);
  assert.ok(
    group.patch.some((op) => /\/entities\/[^/]+\/regionId$/.test(op.path) && op.value === 'cellar'),
    '移动补丁应被注入裁决',
  );
});