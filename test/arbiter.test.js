import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, createEntity } from '../server/state.js';
import {
  hardRules,
  validateVerdict,
  sanitizePatch,
  sanitizeAudience,
  rulesOnlyVerdicts,
  canAct,
} from '../server/arbiter.js';

function makeRoom() {
  const state = createRoomState('r_test');
  const alice = createEntity(state, { name: '爱丽丝' });
  const bob = createEntity(state, { name: '比尔' });
  return { state, alice, bob };
}

function action(actor, patch = {}) {
  return {
    actionId: 'ac_1',
    actorId: actor.id,
    kind: 'speak',
    intent: '我向酒保打听消息',
    targets: [],
    ...patch,
  };
}

test('死亡角色提交动作被硬规则驳回且不产生模型调用', () => {
  const { state, alice } = makeRoom();
  state.entities[alice.id].status = 'dead';
  const result = hardRules({ state, action: action(alice) });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'actor_dead');
});

test('濒死角色只能说话或观察', () => {
  const { state, alice, bob } = makeRoom();
  state.entities[alice.id].status = 'incapacitated';
  assert.equal(hardRules({ state, action: action(alice) }).ok, true);
  const attack = action(alice, { kind: 'attack', targets: [{ entityId: bob.id }] });
  assert.equal(hardRules({ state, action: attack }).code, 'actor_incapacitated');
  assert.equal(canAct(state.entities[alice.id]).allowedKinds.includes('speak'), true);
});

test('跨区作用默认驳回', () => {
  const { state, alice, bob } = makeRoom();
  state.entities[bob.id].regionId = 'cellar';
  const result = hardRules({
    state,
    action: action(alice, { kind: 'attack', targets: [{ entityId: bob.id }] }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'out_of_range');
});

test('目标不存在与意图长度校验', () => {
  const { state, alice } = makeRoom();
  assert.equal(
    hardRules({ state, action: action(alice, { targets: [{ entityId: 'e_ghost' }] }) }).code,
    'unknown_target',
  );
  assert.equal(hardRules({ state, action: action(alice, { intent: '' }) }).code, 'bad_intent');
  assert.equal(hardRules({ state, action: action(alice, { kind: 'dance' }) }).code, 'bad_kind');
});

test('输出校验：越权路径被拒绝', () => {
  const { state, alice } = makeRoom();
  const raw = {
    verdict: 'allow',
    reason: '',
    patch: [{ op: 'set', path: '/rules/beatWindowMs', value: 1 }],
    narration: '',
  };
  const checked = validateVerdict(raw, state);
  assert.equal(checked.ok, false);

  const good = validateVerdict(
    {
      verdict: 'partial',
      reason: '毒药生效',
      patch: [{ op: 'set', path: `/entities/${alice.id}/status`, value: 'incapacitated' }],
      narration: '毒药发作。',
    },
    state,
  );
  assert.equal(good.ok, true);
  assert.equal(good.patch.length, 1);
});

test('输出校验：requiresCheck 合法则透传，非法则拒绝', () => {
  const { state } = makeRoom();
  const ok = validateVerdict(
    { verdict: 'allow', reason: '', patch: [], narration: '', requiresCheck: { dc: 15, ability: 'dex' } },
    state,
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.requiresCheck, { dc: 15, ability: 'dex' });

  const bad = validateVerdict(
    { verdict: 'allow', reason: '', patch: [], narration: '', requiresCheck: { dc: 0, ability: 'dex' } },
    state,
  );
  assert.equal(bad.ok, false);
});

test('数值裁剪：血量归零转濒死而不是整批拒绝', () => {
  const { state, bob } = makeRoom();
  const { patch } = sanitizePatch([{ op: 'add', path: `/entities/${bob.id}/attrs/hp`, value: -999 }], state);
  const hpOp = patch.find((op) => op.path === `/entities/${bob.id}/attrs/hp`);
  assert.equal(hpOp.op, 'set');
  assert.equal(hpOp.value, 0);
  const statusOp = patch.find((op) => op.path === `/entities/${bob.id}/status`);
  assert.equal(statusOp.value, 'incapacitated');
});

test('纯规则裁决：攻击产生伤害补丁，未开 PvP 则拒绝', () => {
  const { state, alice, bob } = makeRoom();
  const attack = action(alice, { kind: 'attack', targets: [{ entityId: bob.id }] });
  const disabled = rulesOnlyVerdicts([attack], state);
  assert.equal(disabled[0].verdict, 'reject');

  state.rules.allowPvp = true;
  const enabled = rulesOnlyVerdicts([attack], state);
  assert.equal(enabled[0].patch[0].op, 'add');
  assert.equal(enabled[0].patch[0].path, `/entities/${bob.id}/attrs/hp`);
});

test('受众校验：缺省为区域，entities 必须限定在参与者内', () => {
  const { state, alice, bob } = makeRoom();
  const participants = new Set([alice.id, bob.id]);

  // 缺省 -> 区域（回退到发起者区域）
  const defaults = sanitizeAudience(undefined, state, participants);
  assert.deepEqual(defaults, { kind: 'region', regionId: 'hall' });

  // 未知区域 -> 回退而非抛错（模型抄 schema 示例不应崩仲裁）
  const unknownRegion = sanitizeAudience({ kind: 'region', regionId: 'ghost' }, state, participants);
  assert.deepEqual(unknownRegion, { kind: 'region', regionId: 'hall' });

  // 合法私密受众
  const privateOk = sanitizeAudience(
    { kind: 'entities', entityIds: [alice.id, bob.id] },
    state,
    participants,
  );
  assert.equal(privateOk.kind, 'entities');
  assert.deepEqual(privateOk.entityIds, [alice.id, bob.id]);

  // 发给参与者以外的人 -> 拒绝
  const outsider = createEntity(state, { name: '旁观者' });
  assert.throws(
    () => sanitizeAudience({ kind: 'entities', entityIds: [outsider.id] }, state, participants),
    /参与者/,
  );
  // 未知实体
  assert.throws(
    () => sanitizeAudience({ kind: 'entities', entityIds: ['e_ghost'] }, state, participants),
    /未知实体/,
  );
  // 空实体列表
  assert.throws(() => sanitizeAudience({ kind: 'entities', entityIds: [] }, state, participants));
  // 非法 kind
  assert.throws(() => sanitizeAudience({ kind: 'gm' }, state, participants));
});
