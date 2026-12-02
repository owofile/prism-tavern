// LLM 客户端：瞬时故障自动重试、确定性错误不重试、超时不重试。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlmClient } from '../server/llm.js';

const BODY = JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { total_tokens: 1 } });

function makeClient() {
  return createLlmClient({
    baseUrl: 'https://mock.invalid/v1',
    apiKey: 'test-key',
    model: 'mock-model',
    responseFormat: null,
    timeoutMs: 2000,
  });
}

function withFetch(impl) {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  return () => { globalThis.fetch = real; };
}

test('瞬时故障(fetch failed)自动重试一次并成功', async () => {
  let calls = 0;
  const restore = withFetch(async () => {
    calls += 1;
    if (calls === 1) throw new Error('fetch failed');
    return { ok: true, json: async () => JSON.parse(BODY) };
  });
  try {
    const result = await makeClient().chatJson({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(result.content, '{"ok":true}');
    assert.equal(calls, 2, '应恰好重试一次');
  } finally {
    restore();
  }
});

test('限流(429)自动重试；重试后仍失败才抛出', async () => {
  let calls = 0;
  const restore = withFetch(async () => {
    calls += 1;
    return { ok: false, status: 429, text: async () => 'rate limited' };
  });
  try {
    await assert.rejects(
      () => makeClient().chatJson({ messages: [{ role: 'user', content: 'hi' }] }),
      /llm-http-429/,
    );
    assert.equal(calls, 2, '429 应重试一次');
  } finally {
    restore();
  }
});

test('确定性错误(401 / 模型下线)不重试', async () => {
  let calls = 0;
  const restore = withFetch(async () => {
    calls += 1;
    return { ok: false, status: 401, text: async () => 'invalid api key' };
  });
  try {
    await assert.rejects(
      () => makeClient().chatJson({ messages: [{ role: 'user', content: 'hi' }] }),
      /llm-http-401/,
    );
    assert.equal(calls, 1, '无权限类错误重试无意义');
  } finally {
    restore();
  }
});

test('超时不重试（模型慢，重试只会让回合等待翻倍）', async () => {
  let calls = 0;
  const restore = withFetch(async () => {
    calls += 1;
    throw new Error('The operation was aborted due to timeout');
  });
  try {
    await assert.rejects(
      () => makeClient().chatJson({ messages: [{ role: 'user', content: 'hi' }] }),
      /timeout/,
    );
    assert.equal(calls, 1, '超时应直接交给上层降级');
  } finally {
    restore();
  }
});

test('chatJsonOnce 永不重试（供诊断/测试）', async () => {
  let calls = 0;
  const restore = withFetch(async () => {
    calls += 1;
    throw new Error('fetch failed');
  });
  try {
    await assert.rejects(() => makeClient().chatJsonOnce({ messages: [{ role: 'user', content: 'hi' }] }));
    assert.equal(calls, 1);
  } finally {
    restore();
  }
});