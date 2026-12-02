// AI 遥测（L0）：记录所有 AI 调用（prompt 输入 / 模型输出 / reasoning 思考链 / 耗时 / 用量 / 成败）
// 与流程事件（真人/AI 行动、阶段切换、裁决结果），供 GM 观测台复盘排障。
// 只写内存环形缓冲 + JSONL 落盘；任何失败静默，绝不阻断主流程。不记录 apiKey。
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { log } from './logger.js';

function clip(value, max) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max)}…(+${s.length - max})` : s;
}

export function createAiTelemetry({ dataDir = null, capacity = 300, maxIn = 2000, maxOut = 4000, maxReason = 6000, maxBytes = 4 * 1024 * 1024 } = {}) {
  const file = dataDir ? resolve(dataDir, 'ai-calls.jsonl') : null;
  const buf = [];
  let nextId = 1;
  // 启动回填：从 JSONL 读最近 capacity 条进内存（服务重启后观测台仍有历史）。
  if (file && existsSync(file)) {
    try {
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-capacity);
      for (const line of lines) {
        try {
          const e = JSON.parse(line);
          if (e && typeof e.id === 'number') {
            buf.push(e);
            if (e.id >= nextId) nextId = e.id + 1;
          }
        } catch {
          /* 跳过坏行 */
        }
      }
      log.info('ai', `遥测回填 ${buf.length} 条历史`);
    } catch (error) {
      log.warn('ai', `遥测回填失败: ${error?.message ?? error}`);
    }
  }
  let persistChain = Promise.resolve();
  // 落盘自限：文件字节数超过阈值就用内存环形缓冲（最近 capacity 条）重写，钉死磁盘占用。
  let writtenBytes = file && existsSync(file) ? statSync(file).size : 0;

  function compactFile() {
    const content = buf.map((e) => JSON.stringify(e)).join('\n') + '\n';
    return writeFile(file, content, 'utf8').then(() => {
      writtenBytes = Buffer.byteLength(content);
      log.info('ai', `遥测落盘压缩至 ${buf.length} 条（${writtenBytes} bytes）`);
    });
  }

  function normalize(entry) {
    const e = { id: nextId++, ts: Date.now(), ...entry };
    if (Array.isArray(e.in)) {
      e.in = e.in.map((m) => ({ role: m.role, content: clip(m.content, maxIn) }));
    }
    if (e.out != null) e.out = clip(e.out, maxOut);
    if (e.reasoning != null) e.reasoning = clip(e.reasoning, maxReason);
    if (e.error != null) e.error = clip(e.error, 400);
    if (e.intent != null) e.intent = clip(e.intent, 300);
    return e;
  }

  function persist(e) {
    if (!file) return;
    persistChain = persistChain
      .then(async () => {
        await mkdir(dirname(file), { recursive: true });
        const line = `${JSON.stringify(e)}\n`;
        await appendFile(file, line, 'utf8');
        writtenBytes += Buffer.byteLength(line);
        if (writtenBytes > maxBytes) await compactFile();
      })
      .catch((error) => log.warn('ai', `遥测落盘失败: ${error?.message ?? error}`));
  }

  // 记录一条；kind='llm' | 'action' | 'phase' | 'verdict'。返回写入后的条目。
  function record(entry) {
    try {
      const e = normalize(entry);
      buf.push(e);
      if (buf.length > capacity) buf.splice(0, buf.length - capacity);
      persist(e);
      return e;
    } catch (error) {
      log.warn('ai', `遥测记录失败: ${error?.message ?? error}`);
      return null;
    }
  }

  // llm.chatJson 的 onCall 适配（成功/失败都记）。
  function onCall(meta = {}) {
    return record({ kind: 'llm', ...meta });
  }

  function recent({ roomId = null, kind = null, role = null, after = 0, limit = 120 } = {}) {
    let items = buf.filter((e) => e.id > after);
    if (roomId) items = items.filter((e) => e.roomId === roomId);
    if (kind) items = items.filter((e) => e.kind === kind);
    if (role) items = items.filter((e) => e.role === role);
    items = items.slice(-limit);
    return { nextId, entries: items };
  }

  function stats({ roomId = null } = {}) {
    const items = roomId ? buf.filter((e) => e.roomId === roomId) : buf;
    const llm = items.filter((e) => e.kind === 'llm');
    const errs = llm.filter((e) => e.ok === false);
    const byRoom = {};
    for (const e of items) {
      const key = e.roomId || '-';
      byRoom[key] = (byRoom[key] || 0) + 1;
    }
    return {
      total: items.length,
      llmCalls: llm.length,
      errors: errs.length,
      avgMs: llm.length ? Math.round(llm.reduce((sum, e) => sum + (e.ms || 0), 0) / llm.length) : 0,
      byRoom,
      nextId,
    };
  }

  function rooms() {
    return [...new Set(buf.map((e) => e.roomId).filter(Boolean))];
  }

  return { record, onCall, recent, stats, rooms, get nextId() { return nextId; } };
}
