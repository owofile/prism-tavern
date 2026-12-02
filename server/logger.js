// 结构化日志（L0）：模块级默认实例，默认输出 console；index.js 可 configureLogger 开启文件日志。
// 零依赖、零配置；文件按大小轮转（保留 rotation 份），写盘串行化避免交错。
import { mkdir, appendFile, stat, rename, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let currentLevel = LEVELS.info;
let target = null; // { dir, file, maxBytes, rotation }
let writeQueue = Promise.resolve();

function ts() {
  return new Date().toISOString();
}

function line(level, tag, msg) {
  return `[${ts()}] [${level.toUpperCase()}] [${tag}] ${msg}`;
}

function mirror(level, text) {
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
}

async function writeLine(text) {
  if (!target) return;
  await mkdir(target.dir, { recursive: true });
  await appendFile(target.file, `${text}\n`, 'utf8');
  const info = await stat(target.file).catch(() => null);
  if (info && info.size > target.maxBytes) await rotate();
}

async function rotate() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rotated = join(target.dir, `prism-${stamp}.log`);
  try {
    await rename(target.file, rotated);
  } catch {
    return;
  }
  try {
    const names = (await readdir(target.dir)).filter((name) => /^prism-.*\.log$/.test(name)).sort();
    while (names.length > target.rotation) {
      await unlink(join(target.dir, names.shift())).catch(() => {});
    }
  } catch {
    /* 清理失败忽略 */
  }
}

function emit(level, tag, msg) {
  if (LEVELS[level] < currentLevel) return;
  const text = line(level, tag, msg);
  mirror(level, text);
  if (target) {
    writeQueue = writeQueue.then(() => writeLine(text)).catch(() => {});
  }
}

// 配置日志目标。dir 为空则保持仅 console。level: debug|info|warn|error。
export function configureLogger({ dir = null, level = 'info', maxBytes = 5 * 1024 * 1024, rotation = 5, file = 'prism.log' } = {}) {
  if (LEVELS[level] !== undefined) currentLevel = LEVELS[level];
  target = dir ? { dir, file: join(dir, file), maxBytes, rotation } : null;
}

// 等待所有排队写完成（进程关闭前调用）。
export async function flushLog() {
  await writeQueue;
}

export const log = {
  debug: (tag, msg) => emit('debug', tag, msg),
  info: (tag, msg) => emit('info', tag, msg),
  warn: (tag, msg) => emit('warn', tag, msg),
  error: (tag, msg) => emit('error', tag, msg),
  _target: () => target,
};
