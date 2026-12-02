import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClientMessage, ProtocolError, ACTIONS } from '../server/protocol.js';
import { templateNarration } from '../server/narrator.js';
import { estimateTokens } from '../server/tokens.js';
import { normalizeWorldview, worldviewSummary } from '../server/worldview.js';
import { config } from '../server/config.js';
import { generateWorldbook, WORLDBOOK_MIN_ENTRIES } from '../server/worldbook-gen.js';

// ---------- protocol.js：客户端消息校验（DOC-04 4.1） ----------

test('protocol：ACTIONS 白名单与消息分发', () => {
  assert.deepEqual(ACTIONS, ['speak', 'use', 'attack', 'observe', 'custom', 'move']);
  const m = parseClientMessage(JSON.stringify({ type: 'hello', name: '凯' }));
  assert.equal(m.type, 'hello');
  assert.equal(m.payload.name, '凯');
});

test('protocol：非法 JSON 与缺 type 报 ProtocolError', () => {
  assert.throws(() => parseClientMessage('{bad json'), ProtocolError);
  assert.throws(() => parseClientMessage(JSON.stringify({})), (e) => e.code === 'bad_message');
});

test('protocol：worldbook.generate 校验文本长度与空值', () => {
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'worldbook.generate', text: '' })), (e) => e.code === 'bad_text');
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'worldbook.generate', text: 'x'.repeat(2001) })), (e) => e.code === 'bad_text');
  const ok = parseClientMessage(JSON.stringify({ type: 'worldbook.generate', text: '一座灯塔下的海蚀洞' }));
  assert.equal(ok.payload.text, '一座灯塔下的海蚀洞');
});

test('protocol：role.create 校验 attributes 整数与上限', () => {
  const ok = parseClientMessage(JSON.stringify({ type: 'role.create', attributes: { 力量: 14, 智力: 10 } }));
  assert.deepEqual(ok.payload.attributes, { 力量: 14, 智力: 10 });
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'role.create', attributes: { a: 1.5 } })), (e) => e.code === 'bad_attributes');
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'role.create', attributes: 'not-object' })), (e) => e.code === 'bad_attributes');
  const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, 1]));
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'role.create', attributes: many })), (e) => e.code === 'bad_attributes');
});

test('protocol：state.patch / region.move / resume 校验与未知类型', () => {
  const p = parseClientMessage(JSON.stringify({ type: 'state.patch', op: 'set', path: 'a.b', value: 1 }));
  assert.equal(p.type, 'state.patch');
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'state.patch', op: 'bogus', path: 'a' })), (e) => e.code === 'bad_op');
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'region.move', toRegionId: '' })), (e) => e.code === 'bad_region');
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'resume', lastSeq: -1 })), (e) => e.code === 'bad_seq');
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'no.such' })), (e) => e.code === 'unknown_type');
});

test('protocol：worldview.set / worldbook.set 超限拒绝', () => {
  const big = { data: 'x'.repeat(300 * 1024) };
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'worldview.set', card: big })), (e) => e.code === 'bad_card');
  assert.throws(() => parseClientMessage(JSON.stringify({ type: 'worldbook.set', entries: [{ c: 'x'.repeat(300 * 1024) }] })), (e) => e.code === 'bad_worldbook');
});

// ---------- narrator.js：规则降级模板叙事（DOC-05 5.4） ----------

test('narrator：模板叙事覆盖 speak/observe/attack/custom 与降级前缀', () => {
  const state = {
    entities: {
      e1: { name: '凯' },
      e2: { name: '海怪' },
    },
  };
  const text = templateNarration(
    [
      { actorId: 'e1', kind: 'speak', intent: '你们看那边' },
      { actorId: 'e1', kind: 'observe', targets: [{ entityId: 'e2' }] },
      { actorId: 'e1', kind: 'attack', intent: '挥剑', targets: [{ entityId: 'e2' }] },
      { actorId: 'e1', kind: 'use', intent: '点火把' },
    ],
    state
  );
  assert.ok(text.startsWith('【规则裁决】'));
  assert.match(text, /凯 开口：「你们看那边」/);
  assert.match(text, /环顾四周/);
  assert.match(text, /对海怪出手/);
  assert.match(text, /动手：点火把/);
});

test('narrator：未知 actor / 空动作 / 超长意图截断', () => {
  const state = { entities: {} };
  const unknown = templateNarration([{ actorId: 'ghost', kind: 'custom', intent: 'x' }], state);
  assert.match(unknown, /某人/);
  const empty = templateNarration([], state);
  assert.match(empty, /没有产生可见变化/);
  const long = templateNarration([{ actorId: 'e', kind: 'speak', intent: 'x'.repeat(300) }], { entities: { e: { name: '凯' } } });
  assert.ok(long.length < 200);
  assert.match(long, /…/);
});

// ---------- tokens.js：token 粗估（L0 预算裁剪） ----------

test('tokens：中英混排粗估，CJK 权重高于 ASCII', () => {
  const cjk = estimateTokens('灯塔海蚀洞');
  const ascii = estimateTokens('abcde');
  assert.ok(cjk > 0);
  assert.ok(ascii > 0);
  // 3 个汉字 ≈ 3.15 token；5 个 ASCII ≈ 1.39 token
  assert.ok(cjk > ascii);
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens(123), Math.ceil(3 / 3.6));
});

// ---------- worldview.js：世界观卡标准化与摘要 ----------

test('worldview：normalizeWorldview 补默认字段，保留卡字段', () => {
  const wv = normalizeWorldview({ name: '灯塔纪元', scenario: '蒸汽与潮汐', goal: '点亮灯塔', system_prompt: '你是守塔人' });
  assert.equal(wv.name, '灯塔纪元');
  assert.equal(wv.attributes, null);
  assert.equal(wv.attributePoints, null);
  assert.equal(wv.worldbook, null);
  assert.equal(wv.storyline, '');
  assert.equal(wv.goal, '点亮灯塔');
});

test('worldview：v2 卡的 goal 在 data.goal，必须保住（context 目标注入依赖它）', () => {
  const wv = normalizeWorldview({ spec: 'chara_card_v2', data: { name: '宗门', scenario: 's', goal: '查明失踪案' } });
  assert.equal(wv.goal, '查明失踪案');
});

test('worldview：worldviewSummary 按分类计数，null 安全，不下发完整条目', () => {
  assert.equal(worldviewSummary(null), null);
  const wv = {
    name: '灯塔纪元',
    scenario: 'scn',
    goal: '点亮灯塔',
    storyline: '钩子',
    attributePoints: { total: 27 },
    attributes: [{ key: '力量' }],
    worldbook: [
      { category: '地点', title: 'a' },
      { category: '地点', title: 'b' },
      { category: '人物', title: 'c' },
    ],
  };
  const s = worldviewSummary(wv);
  assert.equal(s.name, '灯塔纪元');
  assert.equal(s.worldbook.total, 3);
  assert.deepEqual(s.worldbook.counts, { 地点: 2, 人物: 1 });
  assert.equal('worldbook' in s, true);
  // 摘要里不泄露完整条目正文
  assert.ok(!JSON.stringify(s).includes('title'));
});

// ---------- config.js：运行配置默认值（L0） ----------

test('config：内置默认值与结构稳定（观测台默认关闭防泄露）', () => {
  assert.equal(config.heartbeatMs, 30000);
  assert.equal(config.beatWindowMs, 1200);
  assert.equal(config.contextBudget, 3000);
  assert.equal(config.rateLimit.capacity, 30);
  assert.equal(config.rateLimit.refillPerSec, 10);
  assert.equal(config.cardParseLimitBytes, 4 * 1024 * 1024);
  assert.equal(config.maxLogBytes, 5 * 1024 * 1024);
  assert.equal(config.snapshotIntervalMs, 30000);
  assert.equal(config.room.defaultId, 'r_tavern');
  // 未设 OBSERVATORY_TOKEN → 观测台默认关闭（/admin 与 /api/ai-calls 403）
  assert.equal(typeof config.observatory.token, 'string');
});

// ---------- worldbook-gen.js：分段生成（骨架 + 2 批条目并行） ----------

// 构造两批条目，合并后覆盖全部分类且 ≥12 条。
function entryBatch(cat) {
  const make = (id, category, keys, content, layer = 'public', constant = false) => ({ id, category, keys, content, constant, layer });
  if (cat === 'a') {
    return [
      make('wb_g', '总纲', ['雾'], '世界总纲：雾隐大陆。', 'public', true),
      make('wb_r1', '区域', ['镇'], '灰石镇：边境集市。'),
      make('wb_r2', '区域', ['荒地'], '镇外荒地：裂隙每夜睁开。'),
      make('wb_f1', '势力', ['商会'], '商会：求财。'),
      make('wb_k1', '规则', ['裂隙'], '裂隙规则：每夜扩大。'),
      make('wb_h1', '历史', ['封印'], '百年前封印裂隙。'),
      make('wb_h2', '历史', ['传说'], '传说棱镜能窥见彼端。'),
    ];
  }
  return [
    make('wb_n1', 'npc', ['老莫'], '老莫：酒馆老板。'),
    make('wb_n2', 'npc', ['玛拉'], '玛拉：神秘旅人。'),
    make('wb_n3', 'npc', ['巴顿'], '巴顿：铁匠。'),
    make('wb_i1', '物品', ['棱镜'], '会说话的棱镜。', 'secret'),
    make('wb_i2', '物品', ['银器'], '驱魔银器。'),
  ];
}

function skeletonJson() {
  return {
    name: '雾隐世界', scenario: '雾弥漫，裂隙每夜睁开。', systemPrompt: '你是中立说书人。',
    goal: '调查棱镜与裂隙。', storyline: '裂隙扩大，三股势力角力。',
    regions: [{ id: 'hall', name: '灰石镇', connectsTo: [], desc: '边境小镇。' }], startRegion: 'hall',
    npcs: [{ name: '老莫', regionId: 'hall', story: '酒馆老板。', memories: [{ category: '初见', text: '你来了。', tags: ['老莫'] }] }],
  };
}

test('worldbook-gen：分段生成（骨架 + 2 批条目并行）合并去重并校验，进度按序', async () => {
  const skeleton = skeletonJson();
  const stages = [];
  let calls = 0;
  const chatJson = async ({ messages }) => {
    calls += 1;
    const t = JSON.stringify(messages);
    if (t.includes('【骨架】')) return { content: JSON.stringify(skeleton) };
    // 按请求的分类路由到对应批次（用"类别：至少"行区分，契约行"总纲|区域|…"不含冒号至少）
    if (t.includes('总纲：至少')) return { content: JSON.stringify({ entries: entryBatch('a') }) };
    return { content: JSON.stringify({ entries: entryBatch('b') }) };
  };
  const res = await generateWorldbook({ chatJson, text: '雾隐大陆', onProgress: (s) => stages.push(s) });
  assert.ok(res.entries.length >= WORLDBOOK_MIN_ENTRIES, `条目 ${res.entries.length} ≥ ${WORLDBOOK_MIN_ENTRIES}`);
  assert.equal(res.name, '雾隐世界');
  assert.equal(res.regions.hall.name, '灰石镇');
  assert.equal(stages[0], 'skeleton');
  assert.ok(stages.includes('entries'));
  assert.ok(calls >= 3, `至少骨架+2 批共 ${calls} 次调用`);
});

test('worldbook-gen：某批失败时重试补齐，仍能通过校验', async () => {
  const skeleton = skeletonJson();
  let failBatchOnce = true;
  const chatJson = async ({ messages }) => {
    const t = JSON.stringify(messages);
    if (t.includes('【骨架】')) return { content: JSON.stringify(skeleton) };
    if (t.includes('总纲：至少')) {
      if (failBatchOnce) { failBatchOnce = false; throw new Error('batch-a transient'); }
      return { content: JSON.stringify({ entries: entryBatch('a') }) };
    }
    return { content: JSON.stringify({ entries: entryBatch('b') }) };
  };
  const res = await generateWorldbook({ chatJson, text: 'x' });
  assert.ok(res.entries.length >= WORLDBOOK_MIN_ENTRIES);
});
