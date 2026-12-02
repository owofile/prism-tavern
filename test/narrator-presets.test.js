// 叙事预设：无内置内容（由使用者自行编写）、自定义增删改、启用开关、system 注入 + few-shot 预填充。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNarratorPresets } from '../server/narrator-presets.js';
import { assembleContext } from '../server/context.js';
import { createRoomState } from '../server/state.js';

function newPresets() {
  return createNarratorPresets({ dataDir: null });
}

test('无内置预设：出厂为空，由使用者自行新增', () => {
  const presets = newPresets();
  assert.equal(presets.list().length, 0, '默认无任何预设');
  assert.equal(presets.enabledPresets().length, 0, '默认无启用项');
});

test('add/list：自定义预设按加入顺序，保留 role 且默认启用', () => {
  const presets = newPresets();
  presets.add({ id: 'p_sys', name: '系统追加', role: 'system', content: '你是说书人，持续写故事。' });
  presets.add({ id: 'p_u', name: '用户预填', role: 'user', content: '继续。' });
  presets.add({ id: 'p_a', name: '助手预填', role: 'assistant', content: '好的。' });
  const list = presets.list();
  assert.deepEqual(
    list.map((p) => p.id),
    ['p_sys', 'p_u', 'p_a'],
    '按加入顺序',
  );
  assert.equal(list[0].role, 'system');
  assert.equal(list[1].role, 'user');
  assert.equal(list[2].role, 'assistant');
  assert.ok(list.every((p) => !p.builtin), '全部自定义');
  assert.ok(list.every((p) => p.enabled), '默认启用');
});

test('set：可改 enabled / content / name（自定义可编辑）', () => {
  const presets = newPresets();
  presets.add({ id: 'p1', name: '甲', role: 'system', content: '原内容' });
  presets.set('p1', { enabled: false });
  assert.equal(presets.get('p1').enabled, false, '可停用');
  assert.equal(presets.enabledPresets().length, 0, '停用后不进注入数组');
  presets.set('p1', { enabled: true });
  presets.set('p1', { content: '改后内容', name: '乙' });
  assert.equal(presets.get('p1').content, '改后内容');
  assert.equal(presets.get('p1').name, '乙');
});

test('remove：自定义可删；重复 id 拒绝；未知 id 拒绝', () => {
  const presets = newPresets();
  presets.add({ id: 'p1', name: '甲', role: 'system', content: 'x' });
  assert.equal(presets.remove('p1'), true);
  assert.equal(presets.list().length, 0);
  assert.throws(() => presets.add({ id: 'p1', name: '甲', content: '' }) && presets.add({ id: 'p1', name: '乙', content: '' }), /已存在/, '重复 id 拒绝');
  assert.throws(() => presets.remove('nope'), /unknown-preset/, '未知 id 拒绝');
});

test('enabledPresets：仅启用且有内容，带 role 且保序', () => {
  const presets = newPresets();
  presets.add({ id: 's', name: 's', role: 'system', content: '系统提示' });
  presets.add({ id: 'u1', name: 'u1', role: 'user', content: '用户一' });
  presets.add({ id: 'a1', name: 'a1', role: 'assistant', content: '助手一' });
  presets.add({ id: 'blank', name: 'blank', role: 'system', content: '   ' });
  presets.set('u1', { enabled: false });
  const arr = presets.enabledPresets();
  assert.deepEqual(
    arr.map((p) => p.role),
    ['system', 'assistant'],
    'system 在前，停用的 user1 与空内容 blank 被剔除',
  );
});

test('注入机制：自定义 system 进 system 顶部，user/assistant 作 few-shot（仅主 API）', () => {
  const presets = newPresets();
  presets.add({ id: 's', name: 's', role: 'system', content: '【沉浸叙事】' });
  presets.add({ id: 'u1', name: 'u1', role: 'user', content: '【用户预填】' });
  presets.add({ id: 'a1', name: 'a1', role: 'assistant', content: '【助手预填】' });
  const state = createRoomState('r_preset');
  const ctx = assembleContext({
    state,
    viewer: { entityId: null, role: 'host' },
    events: [],
    actions: [],
    narratorPresets: presets.enabledPresets(),
  });
  assert.ok(ctx.messages[0].role === 'system', 'messages[0] 为 system');
  assert.ok(ctx.messages[0].content.startsWith('【沉浸叙事】'), '自定义 system 注入 system 顶部');
  assert.ok(ctx.messages[0].content.includes('【世界规则】'), 'system 预设后接正文槽位');
  const roles = ctx.messages.map((m) => m.role);
  assert.deepEqual(roles, ['system', 'user', 'assistant', 'user'], 'few-shot 预填充接 system、末尾为裁决指令');
  assert.ok(ctx.messages[1].content.includes('【用户预填】'), 'user 预填充');
  assert.ok(ctx.messages[2].content.includes('【助手预填】'), 'assistant 预填充');
  assert.ok(ctx.messages.at(-1).content.includes('只返回 JSON'), '最终仍为裁决指令');
});

test('无预设时 assembleContext 不注入（不破坏旧路径）', () => {
  const state = createRoomState('r_plain');
  const ctx = assembleContext({ state, viewer: { entityId: null, role: 'host' }, events: [], actions: [] });
  assert.equal(ctx.messages.length, 2, '无预设：仅 system + 裁决指令');
  assert.ok(ctx.messages[0].content.includes('【世界规则】'), '正文槽位仍在');
});
