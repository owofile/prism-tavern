import test from 'node:test';
import assert from 'node:assert/strict';
import { standardizeEntries, selectActiveEntries } from '../server/worldbook.js';
import { worldviewSummary } from '../server/worldview.js';

const BOOK = {
  entries: [
    { keys: ['酒保'], content: '老酒保知道秘密。', insertion_order: 100 },
    { keys: ['吧台'], content: '吧台后有暗门。', insertion_order: 200 },
    { keys: ['moon'], content: '月光下的约定。', insertion_order: 300, constant: true },
    { keys: ['酒窖'], content: '酒窖里堆满木桶。', insertion_order: 50, enabled: false },
    {
      keys: ['匕首'],
      secondary_keys: ['仪式'],
      content: '仪式匕首。',
      insertion_order: 150,
      case_sensitive: true,
    },
  ],
};

test('standardizeEntries 映射 v2 字段', () => {
  const entries = standardizeEntries(BOOK);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].keys[0], '酒保');
  assert.equal(entries[0].insertionOrder, 100);
  assert.equal(entries[2].constant, true);
  assert.equal(entries[3].enabled, false);
});

test('selectActiveEntries：常量恒激活，关键词命中，禁用跳过，次级键 AND', () => {
  const entries = standardizeEntries(BOOK);
  const { entries: active } = selectActiveEntries(entries, { text: '我走到吧台，问酒保关于匕首的事。' });
  const ids = active.map((entry) => entry.id);
  assert.ok(ids.includes('wb_0')); // 酒保
  assert.ok(ids.includes('wb_1')); // 吧台
  assert.ok(ids.includes('wb_2')); // 常量
  assert.ok(!ids.includes('wb_3')); // 禁用
  assert.ok(!ids.includes('wb_4')); // 次级键未命中（无"仪式"）
});

test('selectActiveEntries：次级键命中才激活，大小写敏感', () => {
  const entries = standardizeEntries(BOOK);
  const hit = selectActiveEntries(entries, { text: '仪式匕首 在桌上。' }).entries;
  assert.ok(hit.some((entry) => entry.id === 'wb_4'));

  const miss = selectActiveEntries(entries, { text: '仪式 DAGGER 在桌上。' }).entries;
  assert.ok(!miss.some((entry) => entry.id === 'wb_4'));
});

test('selectActiveEntries：预算裁剪按排序后的优先级', () => {
  const entries = standardizeEntries({
    entries: [
      { keys: ['a'], content: '短内容', insertion_order: 1, priority: 10 },
      { keys: ['b'], content: 'x'.repeat(500), insertion_order: 2, priority: 1 },
    ],
  });
  const { entries: picked, tokens } = selectActiveEntries(entries, { text: 'a b', budgetTokens: 30 });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].keys[0], 'a');
  assert.ok(tokens < 30);
});

// ---------- DOC-15 区域法则（regionIds）：下潜换区自动触发该层法则 ----------
const REGION_BOOK = {
  entries: [
    { keys: ['奥斯'], content: '奥斯法则。', insertion_order: 10 },
    { keys: ['深渊法则'], region_ids: ['abyss_layer_5'], content: '五层法则：地底湖。', insertion_order: 20 },
    { keys: ['七层'], region_ids: ['abyss_layer_7'], content: '七层法则：绝对死亡。', insertion_order: 30 },
    { keys: [], constant: true, content: '总纲：向下即向死而生。', insertion_order: 1 },
    { keys: ['关键词'], content: '普通条目。', insertion_order: 40 },
  ],
};

test('regionIds：当前区域命中即强制激活，无需关键词', () => {
  const entries = standardizeEntries(REGION_BOOK);
  const { entries: picked } = selectActiveEntries(entries, {
    text: '我继续往下走',
    currentRegionId: 'abyss_layer_5',
  });
  const ids = picked.map((entry) => entry.id);
  assert.ok(ids.includes('wb_1')); // 五层法则强制激活（文本未提"深渊法则"）
  assert.ok(!ids.includes('wb_2')); // 七层法则：不在当前区域
});

test('regionIds：未命中当前区域则不激活（无关键词、无蓝灯）', () => {
  const entries = standardizeEntries(REGION_BOOK);
  const { entries: picked } = selectActiveEntries(entries, { text: '我继续往下走', currentRegionId: 'os' });
  assert.ok(!picked.some((entry) => entry.id === 'wb_1'));
  assert.ok(!picked.some((entry) => entry.id === 'wb_2'));
});

test('regionIds：预算受限时区域法则优先于普通条目', () => {
  const entries = standardizeEntries({
    entries: [
      { keys: ['法则'], region_ids: ['deep'], content: '区域法则内容。', insertion_order: 1 },
      { keys: ['法则'], content: 'x'.repeat(300), insertion_order: 2 },
    ],
  });
  const { entries: picked } = selectActiveEntries(entries, { text: '法则', budgetTokens: 30, currentRegionId: 'deep' });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].regionIds[0], 'deep');
});

test('无 regionIds：不传 currentRegionId 时行为与旧逻辑一致', () => {
  const entries = standardizeEntries(REGION_BOOK);
  const { entries: picked } = selectActiveEntries(entries, { text: '奥斯 的探窟家' });
  assert.ok(picked.some((entry) => entry.id === 'wb_0')); // 关键词命中
  assert.ok(picked.some((entry) => entry.id === 'wb_3')); // 蓝灯
  assert.ok(!picked.some((entry) => entry.id === 'wb_1')); // 区域法则不误激活
});

// ---------- DOC-16 关键词图片：条目可带 image，命中关键词点击即看立绘 ----------

test('重复 id 合并：分批生成给出同 id 时不重复占预算，关键词与区域取并集', () => {
  const entries = standardizeEntries({
    entries: [
      { id: 'wb_dup', keys: ['莉可'], region_ids: ['os'], content: '短。' },
      { id: 'wb_dup', keys: ['雷古'], region_ids: ['layer1'], content: '更长的正文，用来覆盖前一条。' },
    ],
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, 'wb_dup');
  assert.equal(entries[0].content, '更长的正文，用来覆盖前一条。');
  assert.deepEqual(entries[0].keys, ['莉可', '雷古']);
  assert.deepEqual(entries[0].regionIds, ['os', 'layer1']);
});

test('image：合法地址保留，javascript:/data:/协议相对被丢弃', () => {
  const entries = standardizeEntries({
    entries: [
      { keys: ['莉可'], image: 'https://cdn.example.com/riko.png' },
      { keys: ['雷古'], image: '/art/regu.png' },
      { keys: ['雾织纱'], image: 'art/fog.png' },
      { keys: ['坏地址1'], image: 'javascript:alert(1)' },
      { keys: ['坏地址2'], image: 'data:image/png;base64,AAA' },
      { keys: ['坏地址3'], image: '//evil.example.com/a.png' },
    ],
  });
  assert.equal(entries[0].image, 'https://cdn.example.com/riko.png');
  assert.equal(entries[1].image, '/art/regu.png');
  assert.equal(entries[2].image, 'art/fog.png');
  assert.equal(entries[3].image, '', 'javascript: 拒绝');
  assert.equal(entries[4].image, '', 'data: 拒绝');
  assert.equal(entries[5].image, '', '协议相对拒绝');
});

test('纯图片条目：只有 keys+image 无 content 也被保留（供 art 映射）', () => {
  const entries = standardizeEntries({ entries: [{ keys: ['娜娜奇'], image: '/art/nanachi.png' }] });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].image, '/art/nanachi.png');
  assert.equal(entries[0].content, '');
});

test('art 映射：只含有图条目，secret 不下发，label 取首个关键词', () => {
  const book = [
    { id: 'wb_1', keys: ['莉可', 'Riko'], image: '/art/riko.png', layer: 'public' },
    { id: 'wb_2', keys: ['深渊真相'], image: '/art/secret.png', layer: 'secret' },
    { id: 'wb_3', keys: ['奥森'], layer: 'public' }, // 无图
    { id: 'wb_4', keys: ['穿弹兽'], image: '/art/beast.png', layer: 'known' },
  ];
  const art = worldviewSummary({ name: '深渊', worldbook: book }).art;
  const labels = art.map((a) => a.label);
  assert.ok(labels.includes('莉可'));
  assert.ok(labels.includes('穿弹兽'));
  assert.ok(!labels.includes('深渊真相'), 'secret 不下发');
  assert.ok(!labels.includes('奥森'), '无图条目不进 art');
  const riko = art.find((a) => a.label === '莉可');
  assert.deepEqual(riko.keys, ['莉可', 'Riko']);
  assert.equal(riko.image, '/art/riko.png');
});
