import test from 'node:test';
import assert from 'node:assert/strict';
import { EventLog } from '../server/log.js';

test('seq 单调递增', () => {
  const log = new EventLog();
  const a = log.append({ type: 'a' });
  const b = log.append({ type: 'b' });
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 2);
  assert.equal(a.id, 'ev_1');
});

test('since 只返回游标之后的事件', () => {
  const log = new EventLog();
  log.append({ type: 'a' });
  log.append({ type: 'b' });
  log.append({ type: 'c' });
  assert.deepEqual(
    log.since(1).map((event) => event.seq),
    [2, 3],
  );
  assert.deepEqual(log.since(3), []);
});

test('缓冲裁剪后缺口不可重放', () => {
  const log = new EventLog({ bufferLimit: 2 });
  for (let i = 0; i < 5; i += 1) log.append({ type: 'x' });
  assert.equal(log.oldestSeq(), 4);
  assert.equal(log.canReplay(1), false);
  assert.equal(log.canReplay(3), true);
  assert.equal(log.canReplay(5), true);
});

test('游标超前视为已同步', () => {
  const log = new EventLog();
  log.append({ type: 'a' });
  assert.equal(log.canReplay(10), true);
  assert.deepEqual(log.since(10), []);
});
