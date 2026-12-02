// 观测台接线回归：createLlmManager 注入 onCall 后，role client.chatJson 成功/失败都必须上报遥测（含 model/api/role/telemetry）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlmManager } from '../server/llm-manager.js';

function withFetch(fn) {
  const orig = globalThis.fetch;
  return (async () => {
    try {
      return await fn();
    } finally {
      globalThis.fetch = orig;
    }
  })();
}

test('llm onCall：成功调用上报 model/api/role/telemetry/usage/out/reasoning', () =>
  withFetch(async () => {
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"narration":"hi"}', reasoning_content: 'think' } }], usage: { total_tokens: 42 } }),
    });
    const calls = [];
    const mgr = createLlmManager({ dataDir: null, fallback: {}, onCall: (m) => calls.push(m) });
    await mgr.role('narrator').reconfigure({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm-1' }).chatJson({
      messages: [{ role: 'user', content: 'hi' }],
      telemetry: { roomId: 'r1', purpose: 'arbiter' },
    });
    assert.equal(calls.length, 1, '成功调用必须记录一次');
    const c = calls[0];
    assert.equal(c.model, 'm-1');
    assert.equal(c.role, 'narrator');
    assert.equal(c.api, 'x.test', '脱敏端点');
    assert.equal(c.roomId, 'r1');
    assert.equal(c.purpose, 'arbiter');
    assert.equal(c.ok, true);
    assert.equal(c.out, '{"narration":"hi"}');
    assert.equal(c.reasoning, 'think');
    assert.ok(c.usage.total_tokens === 42);
  }));

test('llm onCall：失败调用也上报 ok=false + error（超时场景）', () =>
  withFetch(async () => {
    globalThis.fetch = async () => {
      const e = new Error('The operation was aborted due to timeout');
      throw e;
    };
    const calls = [];
    const mgr = createLlmManager({ dataDir: null, fallback: {}, onCall: (m) => calls.push(m) });
    await assert.rejects(() =>
      mgr.role('narrator').reconfigure({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm-1' }).chatJson({ messages: [{ role: 'user', content: 'x' }], telemetry: { purpose: 'worldbook' } }),
    );
    assert.equal(calls.length, 1, '失败也要记录');
    assert.equal(calls[0].ok, false);
    assert.match(calls[0].error, /timeout/);
    assert.equal(calls[0].purpose, 'worldbook');
  }));

test('llm chatJson 支持调用级 timeoutMs 覆盖（世界书 60s 不被 client 30s 截断）', () =>
  withFetch(async () => {
    const origTimeout = AbortSignal.timeout;
    let usedMs = null;
    AbortSignal.timeout = (ms) => {
      usedMs = ms;
      return origTimeout.call(AbortSignal, 60000);
    };
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }], usage: {} }) });
    try {
      const mgr = createLlmManager({ dataDir: null, fallback: {}, onCall: () => {} });
      const client = mgr.role('narrator').reconfigure({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm-1', timeoutMs: 30000 });
      await client.chatJson({ messages: [{ role: 'user', content: 'x' }], timeoutMs: 60000 });
      assert.equal(usedMs, 60000, '实际信号应使用调用级 60000ms');
    } finally {
      AbortSignal.timeout = origTimeout;
    }
  }));
