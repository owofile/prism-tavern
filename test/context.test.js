import test from 'node:test';
import assert from 'node:assert/strict';
import { createRoomState, createEntity } from '../server/state.js';
import { assembleContext } from '../server/context.js';
import { standardizeEntries } from '../server/worldbook.js';
import { parseCardJson } from '../server/cards.js';

function makeState() {
  const state = createRoomState('r_ctx');
  const alice = createEntity(state, { name: '爱丽丝' });
  return { state, alice };
}

test('assembleContext 注入角色设定与世界书', () => {
  const { state, alice } = makeState();
  const card = parseCardJson({
    spec: 'chara_card_v2',
    data: { name: '爱丽丝', personality: '谨慎、话少', system_prompt: '你是玩家。' },
  });
  const worldbook = standardizeEntries({
    entries: [
      { keys: ['酒保'], content: '老酒保知道很多秘密。', insertion_order: 100 },
      { keys: ['月亮'], content: '月下誓言。', constant: true },
    ],
  });
  const actions = [{ actionId: 'ac_1', actorId: alice.id, kind: 'speak', intent: '我向酒保打听消息' }];
  const events = [
    { seq: 1, narration: { text: '酒保擦着杯子。' } },
  ];

  const context = assembleContext({ state, viewer: { entityId: alice.id }, events, actions, card, worldbook });
  assert.ok(context.text.includes('【角色设定】'));
  assert.ok(context.text.includes('谨慎、话少'));
  assert.ok(context.text.includes('【世界书】'));
  assert.ok(context.text.includes('老酒保知道很多秘密。'));
  assert.ok(context.text.includes('月下誓言。')); // 常量恒激活
  assert.ok(context.text.includes('<<<UNTRUSTED_BEGIN>>>'));
});

// DOC-15 区域法则：玩家当前区域命中条目 regionIds → 自动激活并带区域名前缀。
test('assembleContext 区域法则：当前区域自动触发并渲染区域名', () => {
  const { state, alice } = makeState();
  state.regions.deep = { id: 'deep', name: '亡骸之海', desc: '地底湖', connectsTo: [] };
  alice.regionId = 'deep';
  const worldbook = standardizeEntries({
    entries: [{ keys: ['深渊法则'], region_ids: ['deep'], content: '五层法则：雾气吞噬声音。', insertion_order: 10 }],
  });
  const context = assembleContext({
    state,
    viewer: { entityId: alice.id },
    events: [],
    actions: [],
    worldbook,
  });
  assert.ok(context.text.includes('区域法则·亡骸之海'));
  assert.ok(context.text.includes('五层法则：雾气吞噬声音。'));

  // 换个区域：该层法则不激活（除非关键词命中）。
  const other = makeState();
  other.state.regions.deep = { id: 'deep', name: '亡骸之海', desc: '', connectsTo: [] };
  const ctx2 = assembleContext({
    state: other.state,
    viewer: { entityId: other.alice.id },
    events: [],
    actions: [],
    worldbook,
  });
  assert.ok(!ctx2.text.includes('五层法则'));
});

test('assembleContext 预算裁剪从最旧事件开始', () => {
  const { state, alice } = makeState();
  const events = Array.from({ length: 20 }, (_, index) => ({
    seq: index + 1,
    narration: { text: `事件${index}：` + '叙'.repeat(80) },
  }));
  // 基线上下文（提示词/世界书/地图）本身占预算，先量出来再给一个紧贴的预算，
  // 保证裁剪一定发生在事件上（否则提示词比预算还大，裁事件也压不回去）。
  const base = assembleContext({
    state,
    viewer: { entityId: alice.id },
    events: [],
    actions: [],
  }).tokens;
  const budgetTokens = base + 200;
  const context = assembleContext({
    state,
    viewer: { entityId: alice.id },
    events,
    actions: [],
    budgetTokens,
  });
  assert.ok(context.dropped > 0);
  assert.ok(context.tokens <= budgetTokens);
});

test('assembleContext 已知秘密注入：只有知情者能看到', () => {
  const { state, alice } = makeState();
  const mole = createEntity(state, { name: '鼹鼠', flags: { secret: true } });
  const unrelated = createEntity(state, { name: '无关者', regionId: 'cellar' });

  // 不知情：不注入已知秘密
  const unaware = assembleContext({ state, viewer: { entityId: alice.id }, events: [], actions: [] });
  assert.ok(!unaware.text.includes('【你已知的秘密】'));

  // 知情：注入已知秘密实体名；未知的无关者不会作为秘密注入
  state.knowledge[alice.id].knownSecrets.push(mole.id);
  const aware = assembleContext({ state, viewer: { entityId: alice.id }, events: [], actions: [] });
  assert.ok(aware.text.includes('【你已知的秘密】'));
  assert.ok(aware.text.includes('鼹鼠'));
  // 当前真值里秘密实体对非知情者隐藏
  assert.ok(!unaware.text.includes('鼹鼠'));
  assert.ok(!unaware.text.includes('【你已知的秘密】'));
});
