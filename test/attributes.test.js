// M8 属性系统：维度标准化、购点成本、校验、模板生成器（LLM/降级）、提示词。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ATTRIBUTE_TEMPLATE,
  normalizeAttributeDefs,
  attributeCost,
  validateAttributes,
  validateAttributeTemplate,
  buildAttributePrompt,
  generateAttributeTemplate,
} from '../server/attributes.js';

const DEFS = normalizeAttributeDefs([
  { id: 'str', label: '力量', min: 3, max: 18, cost: 'linear' },
  { id: 'dex', label: '敏捷', min: 3, max: 18, cost: 'linear' },
]);

test('normalizeAttributeDefs：合法维度、默认 linear、去重与范围校验', () => {
  assert.equal(DEFS.length, 2);
  assert.equal(DEFS[0].cost, 'linear');
  assert.throws(() => normalizeAttributeDefs([{ id: 'str', min: 3, max: 18 }, { id: 'str', min: 3, max: 18 }]), /重复/);
  assert.throws(() => normalizeAttributeDefs([{ id: 'a', min: 20, max: 10 }]), /范围/);
  assert.throws(() => normalizeAttributeDefs([{ id: '', min: 3, max: 18 }]), /id/);
  assert.equal(normalizeAttributeDefs([]), null);
  assert.equal(normalizeAttributeDefs(null), null);
});

test('attributeCost：linear 每点 1 分，从 min 起算', () => {
  assert.equal(attributeCost(10, DEFS[0]), 7); // 10 - 3
  assert.equal(attributeCost(18, DEFS[0]), 15);
});

test('validateAttributes：预算内通过，超预算/域外/缺失拒绝', () => {
  const ok = validateAttributes({ str: 14, dex: 12 }, DEFS, 20);
  assert.equal(ok.ok, true);
  assert.equal(ok.spent, 11 + 9); // (14-3)+(12-3)
  assert.equal(ok.budget, 20);

  const over = validateAttributes({ str: 18, dex: 18 }, DEFS, 20);
  assert.equal(over.ok, false);
  assert.match(over.reason, /超出预算/);

  const outOfRange = validateAttributes({ str: 2, dex: 12 }, DEFS, 20);
  assert.equal(outOfRange.ok, false);

  const missing = validateAttributes({ str: 12 }, DEFS, 20);
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /敏捷/);
});

test('validateAttributeTemplate：合法模板通过，维度数/预算非法拒绝', () => {
  const ok = validateAttributeTemplate({
    attributes: [
      { id: 'a', label: '甲', min: 3, max: 18, cost: 'linear' },
      { id: 'b', label: '乙', min: 3, max: 18, cost: 'linear' },
      { id: 'c', label: '丙', min: 3, max: 18, cost: 'linear' },
    ],
    attributePoints: 27,
  });
  assert.equal(ok.attributes.length, 3);
  assert.equal(ok.attributePoints, 27);

  // 维度数不足
  assert.throws(() => validateAttributeTemplate({ attributes: DEFS, attributePoints: 27 }), /3..8/);
  // 预算非法
  assert.throws(() => validateAttributeTemplate({ attributes: DEFS.concat([{ id: 'c', min: 1, max: 10 }]), attributePoints: 5000 }), /10..1000/);
});

test('buildAttributePrompt：包含世界观设定、输出契约与硬约束', () => {
  const rawCard = {
    data: {
      name: '雾隐世界',
      attributes: [{ id: 'old', label: '旧属性', min: 1, max: 10 }],
      attributePoints: 20,
    },
  };
  const worldview = { name: '雾隐世界', scenario: '雾气弥漫的城邦。', systemPrompt: '说书人。', goal: '找出雾源' };
  const messages = buildAttributePrompt(rawCard, worldview);
  assert.equal(messages[0].role, 'system');
  const user = messages[1].content;
  assert.ok(user.includes('雾隐世界'));
  assert.ok(user.includes('雾气弥漫'));
  assert.ok(user.includes('输出契约'));
  assert.ok(user.includes('3..8'));
  assert.ok(user.includes('attributePoints 为 10..1000'));
  assert.ok(user.includes('不要生搬通用属性'));
});

test('generateAttributeTemplate：LLM 成功用其模板；失败/未配置回退默认', async () => {
  // LLM 成功
  const llm = {
    chatJson: async () => ({
      content: JSON.stringify({
        attributes: [
          { id: 'wit', label: '灵性', min: 3, max: 18, cost: 'linear' },
          { id: 'pow', label: '气力', min: 3, max: 18, cost: 'linear' },
          { id: 'mag', label: '术法', min: 3, max: 18, cost: 'linear' },
        ],
        attributePoints: 30,
      }),
    }),
  };
  const ok = await generateAttributeTemplate({ rawCard: {}, worldview: {}, chatJson: llm.chatJson });
  assert.equal(ok.source, 'llm');
  assert.equal(ok.attributes.length, 3);
  assert.equal(ok.attributePoints, 30);

  // LLM 返回非法内容 -> 回退默认
  const bad = await generateAttributeTemplate({
    rawCard: {},
    worldview: {},
    chatJson: async () => ({ content: '{"attributes":[],"attributePoints":27}' }),
  });
  assert.equal(bad.source, 'default');
  assert.equal(bad.attributes.length, DEFAULT_ATTRIBUTE_TEMPLATE.attributes.length);

  // 未配置 LLM -> 回退默认
  const none = await generateAttributeTemplate({ rawCard: {}, worldview: {}, chatJson: null });
  assert.equal(none.source, 'default');
  assert.equal(none.attributePoints, DEFAULT_ATTRIBUTE_TEMPLATE.attributePoints);
});
