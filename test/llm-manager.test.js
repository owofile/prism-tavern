// LLM 配置管理（多角色分工）：角色独立性、脱敏、持久化、迁移、app 路由。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLlmManager } from '../server/llm-manager.js';
import { createApp } from '../server/app.js';

// 测试用假密钥：本文件不存放任何真实 key（见 docs/LLM-CONFIG.md 的脱敏约定）。
const XC = {
  baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
  apiKey: 'ak-c000dead00000000000000000000a4f4',
  model: 'spark-x2.6',
  responseFormat: null,
};
const BAILU = {
  baseUrl: 'https://bailucode.com/openapi',
  apiKey: 'sk-fake0000000000000000000000000b618',
  model: 'bailu-auto',
};

test('默认：narrator/attributes 均未启用，顶层代理 narrator', () => {
  const m = createLlmManager({ dataDir: null, fallback: {} });
  assert.equal(m.enabled, false);
  assert.equal(m.model, '');
  assert.equal(m.role('narrator').enabled, false);
  assert.equal(m.role('attributes').enabled, false);
});

test('保存不会用脱敏掩码/空值覆盖真实密钥（否则模型静默失效，生成一直卡住）', () => {
  const m = createLlmManager({ dataDir: null, fallback: {} });
  m.set({ role: 'attributes', baseUrl: XC.baseUrl, apiKey: XC.apiKey, model: XC.model, responseFormat: null });
  assert.equal(m.role('attributes').enabled, true, '前提：真实 key 已配置');
  // 前端回传 get() 给的脱敏形态
  m.set({ role: 'attributes', baseUrl: XC.baseUrl, apiKey: 'sk-144…b618', model: 'bailu-auto', responseFormat: null });
  assert.equal(m.role('attributes').enabled, true, '脱敏掩码不应覆盖真实 key');
  m.set({ role: 'attributes', baseUrl: XC.baseUrl, apiKey: '', model: 'bailu-auto', responseFormat: null });
  assert.equal(m.role('attributes').enabled, true, '空 key 不应清除真实 key');
  // 明确换 key 仍然生效
  m.set({ role: 'attributes', baseUrl: BAILU.baseUrl, apiKey: BAILU.apiKey, model: BAILU.model, responseFormat: null });
  assert.equal(m.role('attributes').enabled, true, '显式新 key 应正常保存');
});

test('test 连接时回退到已保存的真实密钥（不回传掩码也不会报缺 key）', async () => {
  const m = createLlmManager({ dataDir: null, fallback: {} });
  m.set({ role: 'attributes', baseUrl: XC.baseUrl, apiKey: XC.apiKey, model: XC.model, responseFormat: null });
  // 用不可达端点：只需验证错误不是"缺密钥"，证明掩码 key 已被回退成真实密钥
  const r = await m.test({ role: 'attributes', baseUrl: 'https://invalid.invalid/v1', apiKey: 'sk-144…b618', model: XC.model });
  assert.notEqual(r.error, '请填写完整的 baseUrl / apiKey / model', '掩码 key 应回退到已保存密钥');
  assert.equal(r.ok, false, '不可达端点理应失败');
});

test('角色独立：set narrator 只影响 narrator，attributes 不受影响', () => {
  const m = createLlmManager({ dataDir: null, fallback: {} });
  const view = m.set({ role: 'narrator', ...XC });
  assert.equal(m.role('narrator').enabled, true);
  assert.equal(m.role('narrator').model, 'spark-x2.6');
  assert.equal(m.role('attributes').enabled, false); // 不受影响
  assert.equal(view.roles.narrator.enabled, true);
  assert.equal(view.roles.narrator.apiKey, 'ak-c00…a4f4'); // 脱敏前6后4
  assert.notEqual(view.roles.narrator.apiKey, XC.apiKey);
  assert.equal(view.roles.attributes.enabled, false);
});

test('角色独立：set attributes 只改 attributes，narrator 不变', () => {
  const m = createLlmManager({ dataDir: null, fallback: {} });
  m.set({ role: 'narrator', ...XC });
  const view = m.set({ role: 'attributes', ...BAILU });
  assert.equal(m.role('narrator').model, 'spark-x2.6'); // 不变
  assert.equal(m.role('attributes').model, 'bailu-auto');
  assert.equal(view.roles.narrator.model, 'spark-x2.6');
  assert.equal(view.roles.attributes.model, 'bailu-auto');
});

test('角色 client 相互独立（不同实例）', () => {
  const m = createLlmManager({ dataDir: null, fallback: {} });
  assert.notEqual(m.role('narrator'), m.role('attributes'));
});

test('持久化按角色，重新加载后各自恢复', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'llm-roles-'));
  try {
    const m1 = createLlmManager({ dataDir: dir, fallback: {} });
    m1.set({ role: 'narrator', ...XC });
    m1.set({ role: 'attributes', ...BAILU });
    const m2 = createLlmManager({ dataDir: dir, fallback: {} });
    assert.equal(m2.role('narrator').model, 'spark-x2.6');
    assert.equal(m2.role('narrator').enabled, true);
    assert.equal(m2.role('attributes').model, 'bailu-auto');
    assert.equal(m2.role('attributes').enabled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('旧单层格式迁移为 narrator', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'llm-migrate-'));
  try {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(dir, 'llm-config.json'), JSON.stringify(XC), 'utf8');
    const m = createLlmManager({ dataDir: dir, fallback: {} });
    assert.equal(m.role('narrator').model, 'spark-x2.6');
    assert.equal(m.role('narrator').enabled, true);
    assert.equal(m.role('attributes').enabled, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('预设清单含 xingchen/bailucode/sensenova', () => {
  const m = createLlmManager({ dataDir: null, fallback: {} });
  const presets = m.listPresets();
  for (const id of ['xingchen', 'bailucode', 'sensenova']) {
    assert.ok(presets.find((p) => p.id === id), `缺少预设 ${id}`);
  }
  const xc = presets.find((p) => p.id === 'xingchen');
  assert.equal(xc.model, 'spark-x2.6');
  assert.equal(xc.responseFormat, null);
});

test('app：GET /api/llm 返回双角色；PUT 按角色更新；GET /api/llm/roles', async (t) => {
  const app = await createApp({ port: 0, host: '127.0.0.1', dataDir: null });
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;

  const before = await fetch(`${base}/api/llm`).then((r) => r.json());
  assert.equal(before.roles.narrator.enabled, false);
  assert.equal(before.roles.attributes.enabled, false);
  assert.ok(Array.isArray(before.roleList) && before.roleList.length >= 2);

  const roles = await fetch(`${base}/api/llm/roles`).then((r) => r.json());
  assert.ok(roles.roles.find((r) => r.id === 'narrator'));
  assert.ok(roles.roles.find((r) => r.id === 'attributes'));

  // 只改 attributes
  const saved = await fetch(`${base}/api/llm`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'attributes', ...BAILU }),
  }).then((r) => r.json());
  assert.equal(saved.roles.attributes.enabled, true);
  assert.equal(saved.roles.attributes.model, 'bailu-auto');
  assert.equal(saved.roles.narrator.enabled, false); // narrator 未动
  assert.notEqual(saved.roles.attributes.apiKey, BAILU.apiKey); // 脱敏

  const after = await fetch(`${base}/api/health`).then((r) => r.json());
  assert.equal(after.llm.available, false); // narrator 未启用，顶层 false
});
