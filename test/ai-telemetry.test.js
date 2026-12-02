// AI 遥测：record/recent 增量游标、筛选、onCall 适配、截断、环形裁剪、stats、落盘自限压缩。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAiTelemetry } from '../server/ai-telemetry.js';

test('record + recent 增量游标（after / nextId）', () => {
  const t = createAiTelemetry({ capacity: 100 });
  t.record({ kind: 'action', roomId: 'r1', actorId: 'a', intent: 'hi' });
  t.record({ kind: 'llm', roomId: 'r1', role: 'narrator', ok: true });
  const first = t.recent({});
  assert.equal(first.entries.length, 2);
  assert.equal(first.nextId, 3);
  const inc = t.recent({ after: first.entries[0].id });
  assert.equal(inc.entries.length, 1, '只取游标之后的新条目');
});

test('recent 按 roomId / kind / role 筛选', () => {
  const t = createAiTelemetry();
  t.record({ kind: 'action', roomId: 'a', role: 'narrator' });
  t.record({ kind: 'action', roomId: 'b' });
  t.record({ kind: 'verdict', roomId: 'a' });
  assert.equal(t.recent({ roomId: 'a' }).entries.length, 2);
  assert.equal(t.recent({ kind: 'action' }).entries.length, 2);
  assert.equal(t.recent({ role: 'narrator' }).entries.length, 1);
});

test('onCall 适配：记录 ok/out/reasoning/in', () => {
  const t = createAiTelemetry();
  t.onCall({ role: 'narrator', purpose: 'arbiter', roomId: 'r1', ms: 120, ok: true, out: '{"narration":"x"}', reasoning: 'think', in: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'go' }] });
  const e = t.recent({}).entries[0];
  assert.equal(e.kind, 'llm');
  assert.equal(e.ok, true);
  assert.equal(e.purpose, 'arbiter');
  assert.ok(e.out.includes('narration'));
  assert.equal(e.reasoning, 'think');
  assert.equal(e.in.length, 2);
});

test('输入/输出按上限截断', () => {
  const t = createAiTelemetry({ maxIn: 10, maxOut: 5 });
  const long = 'x'.repeat(100);
  const e = t.record({ kind: 'llm', in: [{ role: 'user', content: long }], out: long });
  assert.ok(e.in[0].content.length < long.length);
  assert.ok(e.out.length < long.length);
  assert.ok(e.out.includes('…(+' ));
});

test('环形容量裁剪 + stats 聚合', () => {
  const t = createAiTelemetry({ capacity: 3 });
  for (let i = 0; i < 5; i += 1) t.record({ kind: 'llm', roomId: 'r', role: 'narrator', ok: i <= 1, ms: 100 });
  const r = t.recent({});
  assert.equal(r.entries.length, 3);
  assert.equal(r.nextId, 6);
  const s = t.stats({ roomId: 'r' });
  assert.equal(s.byRoom.r, 3);
  assert.equal(s.llmCalls, 3);
  assert.equal(s.errors, 3);
});

test('落盘自限：超过 maxBytes 用环形缓冲重写文件，磁盘不无限膨胀', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prism-obs-'));
  try {
    const t = createAiTelemetry({ dataDir: dir, capacity: 20, maxBytes: 2000 });
    for (let i = 0; i < 200; i += 1) {
      t.record({ kind: 'llm', roomId: 'r', role: 'narrator', ok: true, out: 'x'.repeat(80), in: [{ role: 'user', content: 'y'.repeat(80) }] });
    }
    await new Promise((r) => setTimeout(r, 80)); // 等 persistChain
    const lines = readFileSync(join(dir, 'ai-calls.jsonl'), 'utf8').split('\n').filter(Boolean);
    // 真实约束：文件被钉死在 capacity(20) 行附近（每次超 maxBytes 就用环形缓冲重写），而非 200 条无限膨胀
    assert.ok(lines.length <= 24, `文件行数应有界(≈capacity)，实际 ${lines.length}`);
    const bytes = Buffer.byteLength(readFileSync(join(dir, 'ai-calls.jsonl')));
    assert.ok(bytes < 12000, `磁盘占用应有界不无限膨胀，实际 ${bytes}B`);
    // 内存 recent 与磁盘一致
    assert.equal(t.recent({}).entries.length, 20);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
