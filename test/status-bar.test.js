import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// 前端脚本零构建，这里用 vm 直接加载，既测纯函数也能验证渲染不依赖 innerHTML。
const source = readFileSync(new URL('../public/status-bar.js', import.meta.url), 'utf8');
const sandbox = { self: {}, module: { exports: {} } };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const bar = sandbox.module.exports;

function makeElement(tag) {
  return {
    tagName: tag,
    className: '',
    children: [],
    style: {},
    dataset: {},
    attrs: {},
    textContent: '',
    setAttribute(name, value) { this.attrs[name] = value; },
    appendChild(child) { this.children.push(child); return child; }
  };
}

function makeDocument() {
  return { createElement: makeElement };
}

function walk(node, visit) {
  visit(node);
  (node.children || []).forEach((child) => walk(child, visit));
}

test('基本跨括号语法：抽出并剥离正文', () => {
  const r = bar.parseStatusTokens('你拔出长剑。[血量]120/200');
  assert.equal(r.tokens.length, 1);
  assert.deepEqual(
    { label: r.tokens[0].label, value: r.tokens[0].value, max: r.tokens[0].max, percent: r.tokens[0].percent },
    { label: '血量', value: 120, max: 200, percent: 60 }
  );
  assert.equal(r.text, '你拔出长剑。');
  assert.ok(!r.text.includes('[血量]'), '裸标记必须从正文移除');
});

test('三种括号写法等价', () => {
  const r = bar.parseStatusTokens('[HP:120/200]【魔力 45/80】[耐力]60');
  assert.equal(r.tokens.length, 3);
  assert.equal(r.tokens.map((t) => t.label).join(','), 'HP,魔力,耐力');
  assert.equal(r.tokens[2].max, null, '无分母时不画进度条');
  assert.equal(r.tokens[2].percent, null);
});

test('增减量与百分号', () => {
  const r = bar.parseStatusTokens('[心情]+3 [理智]-10 [饱食]80%');
  assert.equal(r.tokens.length, 3);
  assert.equal(r.tokens[0].delta, 1);
  assert.equal(r.tokens[1].delta, -1);
  assert.equal(bar.valueText(r.tokens[0]), '+3 ▲');
  assert.equal(bar.valueText(r.tokens[1]), '-10 ▼');
  assert.equal(r.tokens[2].unit, '%');
  assert.equal(bar.valueText(r.tokens[2]), '80%');
});

test('多个标记可与正文混排、可出现在行中', () => {
  const r = bar.parseStatusTokens('你喘着气（[血量]40/200），旁边是[魔力]10/80的漩涡。');
  assert.equal(r.tokens.length, 2);
  assert.ok(r.text.includes('你喘着气'));
  assert.ok(r.text.includes('旁边是'));
  assert.ok(r.text.includes('的漩涡。'), '标记两侧正文都要保留');
});

test('小数与负值分母合法化', () => {
  const r = bar.parseStatusTokens('[负重]12.5/40');
  assert.equal(r.tokens[0].value, 12.5);
  assert.equal(r.tokens[0].percent, 31.25);
});

test('优雅降级：半截、非数字、非法分母、空标签一律留在正文', () => {
  const bad = '[血量] [血量]abc []5 [x]10/0 [血]10/-5 [耐力';
  const r = bar.parseStatusTokens(bad);
  assert.equal(r.tokens.length, 0, '非法写法不应产出状态');
  assert.ok(r.text.includes('[血量]abc'), '非法片段必须原样保留');
  assert.ok(r.text.includes('[血量]'));
  assert.ok(r.text.includes('[耐力'));
});

test('超长标签不解析（避免误吞正文方括号）', () => {
  const r = bar.parseStatusTokens('[这是一个非常非常非常非常非常长的标签名超过上限]100/200');
  assert.equal(r.tokens.length, 0);
});

test('保护区间：代码围栏与行内 code 内的示范文本不解析', () => {
  const fenced = bar.parseStatusTokens('说明：\n```\n[血量]120/200\n```\n以上为格式示例');
  assert.equal(fenced.tokens.length, 0, '围栏内不应生成状态');
  const inline = bar.parseStatusTokens('写法形如 `[血量]120/200`，不要直接输出');
  assert.equal(inline.tokens.length, 0, '行内 code 内不应生成状态');
});

test('超过上限的标记只取前 8 个', () => {
  const many = Array.from({ length: 12 }, (_, i) => `[属性${i}]${i}/10`).join(' ');
  const r = bar.parseStatusTokens(many);
  assert.equal(r.tokens.length, bar.MAX_TOKENS);
});

test('重叠不重复消费：整括号式优先于跨括号式', () => {
  const r = bar.parseStatusTokens('[HP:120/200]');
  assert.equal(r.tokens.length, 1);
  assert.equal(r.tokens[0].label, 'HP');
  assert.equal(r.text, '');
});

test('渲染为 DOM，且整棵树不出现 innerHTML', () => {
  // 渲染函数在 vm 沙箱内查找 document，必须注入到 sandbox 而不是宿主 globalThis。
  sandbox.document = makeDocument();
  try {
    const { tokens } = bar.parseStatusTokens('[血量]50/200 [魔力]1/80 [耐力]60');
    const node = bar.buildStatusBar(tokens);
    assert.ok(node, '应返回节点');
    assert.equal(node.className, 'statusbar');
    assert.equal(node.attrs.role, 'group');
    assert.equal(node.children.length, 3);

    let sawInnerHTML = false;
    walk(node, (n) => { if ('innerHTML' in n) sawInnerHTML = true; });
    assert.equal(sawInnerHTML, false, '状态栏必须纯 DOM 构建，不得写 innerHTML');

    const first = node.children[0];
    assert.equal(first.className, 'statusbar-item tone-danger');   // 50/200 = 25% -> danger
    assert.equal(first.children[1].children[0].style.width, '25.0%');
    assert.equal(node.children[1].className, 'statusbar-item tone-danger'); // 1/80
    assert.equal(node.children[2].className, 'statusbar-item tone-flat');   // 无分母
    assert.equal(first.children[0].textContent, '血量');
    assert.equal(first.children[2].textContent, '50 / 200');
  } finally {
    delete sandbox.document;
  }
});

test('色阶：25% 以下危险、60% 以下警示、其余平稳', () => {
  assert.equal(bar.toneFor({ percent: 25 }), 'danger');
  assert.equal(bar.toneFor({ percent: 26 }), 'warn');
  assert.equal(bar.toneFor({ percent: 60 }), 'warn');
  assert.equal(bar.toneFor({ percent: 61 }), 'ok');
  assert.equal(bar.toneFor({ percent: 100 }), 'ok');
});

test('数值越界裁剪到 0..100', () => {
  const over = bar.parseStatusTokens('[血]300/200');
  assert.equal(over.tokens[0].percent, 100);
  const under = bar.parseStatusTokens('[血]-50/200');
  assert.equal(under.tokens[0].percent, 0);
});

test('无标记时正文原样返回', () => {
  const plain = '风从洞口灌进来，吹得绳索吱呀作响。';
  const r = bar.parseStatusTokens(plain);
  assert.equal(r.text, plain);
  assert.equal(r.tokens.length, 0);
});

test('空输入与 null 不抛错', () => {
  for (const input of ['', null, undefined, 0]) {
    const r = bar.parseStatusTokens(input);
    assert.ok(Array.isArray(r.tokens));
    assert.equal(typeof r.text, 'string');
  }
});
