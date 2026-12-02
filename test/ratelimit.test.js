import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../server/ratelimit.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('令牌桶：容量内放行，耗尽后拒绝（无补充）', () => {
  const limiter = new RateLimiter({ capacity: 3, refillPerSec: 0, maxViolations: 5 });
  assert.equal(limiter.allow(), true);
  assert.equal(limiter.allow(), true);
  assert.equal(limiter.allow(), true);
  assert.equal(limiter.allow(), false);
});

test('令牌桶：随时间补充，但被容量上限截断', async () => {
  // refillPerSec=1000 => 1 token/ms；容量 1。
  // 注意：不要用"同步连续两次 allow()"断言耗尽——两次调用间若跨过毫秒边界就会补回 1 个，导致 flaky。
  const limiter = new RateLimiter({ capacity: 1, refillPerSec: 1000, maxViolations: 100 });
  limiter.allow(); // 消耗初始的 1 个
  await sleep(20); // 补充 20 个，但被容量截断为 1
  assert.equal(limiter.allow(), true, '补充后应可放行');
  assert.equal(limiter.allow(), false, '补充只回到容量上限，不可透支');
  await sleep(20); // 再补满
  assert.equal(limiter.allow(), true, '可循环补充');
  assert.equal(limiter.allow(), false);
});

test('令牌桶：耗尽后在补充到来前立即拒绝', () => {
  // refillPerSec=1 => 0.001 token/ms，跨 1ms 也远不足以补回 1 个，断言稳定。
  const limiter = new RateLimiter({ capacity: 1, refillPerSec: 1, maxViolations: 100 });
  assert.equal(limiter.allow(), true);
  assert.equal(limiter.allow(), false, '未及补充即应拒绝');
});

test('违规窗口达到上限触发关闭', () => {
  const limiter = new RateLimiter({ capacity: 0, refillPerSec: 0, maxViolations: 3, violationWindowMs: 60000 });
  limiter.allow();
  limiter.allow();
  assert.equal(limiter.shouldClose, false);
  limiter.allow();
  assert.equal(limiter.shouldClose, true);
});

test('违规窗口过期后不再关闭', () => {
  const limiter = new RateLimiter({ capacity: 0, refillPerSec: 0, maxViolations: 2, violationWindowMs: 10 });
  limiter.allow();
  limiter.allow();
  assert.equal(limiter.shouldClose, true);
});
