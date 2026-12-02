// 日志：configureLogger 写文件、级别过滤、flushLog 落盘。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLogger, flushLog, log } from '../server/logger.js';

test('configureLogger 写结构化日志并可 flush', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'prism-log-'));
  configureLogger({ dir, level: 'info' });
  log.info('test', 'hello 世界');
  log.error('test', 'boom');
  await flushLog();
  const text = await readFile(join(dir, 'prism.log'), 'utf8');
  assert.ok(text.includes('[INFO] [test] hello 世界'));
  assert.ok(text.includes('[ERROR] [test] boom'));
  await rm(dir, { recursive: true, force: true });
  // 复位为仅 console，避免影响后续
  configureLogger({ dir: null });
});
