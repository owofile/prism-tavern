// 审计与备份（L0）：事件日志 JSONL 落盘 + 房间快照持久化 + 启动恢复。
// 只做文件 I/O 与序列化，不碰业务/状态机；恢复由 room 解释快照内容。
// 约束：成员/实体由 createEntity 直接写状态（无 patch），故恢复以快照为准，
// JSONL 仅作审计与轮转；成员加入/离开与定时器都会触发快照。
import { mkdir, appendFile, readFile, writeFile, rename, readdir, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { log } from './logger.js';

function safeRoomId(roomId) {
  return String(roomId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'r_tavern';
}

export class Persistence {
  constructor({
    dir,
    snapshotIntervalMs = 30000,
    maxLogBytes = 5 * 1024 * 1024,
    rotation = 3,
  } = {}) {
    this.dir = dir;
    this.snapshotIntervalMs = snapshotIntervalMs;
    this.maxLogBytes = maxLogBytes;
    this.rotation = rotation;
    this.ready = false;
  }

  roomDir(roomId) {
    return join(this.dir, safeRoomId(roomId));
  }

  async ensureRoomDir(roomId) {
    await mkdir(this.roomDir(roomId), { recursive: true });
  }

  logPath(roomId) {
    return join(this.roomDir(roomId), 'events.jsonl');
  }

  snapPath(roomId) {
    return join(this.roomDir(roomId), 'snapshot.json');
  }

  async init() {
    await mkdir(this.dir, { recursive: true });
    this.ready = true;
  }

  // ---------- 审计日志（JSONL，按大小轮转） ----------

  async appendEvent(roomId, event) {
    if (!this.ready) return;
    const file = this.logPath(roomId);
    const line = `${JSON.stringify(event)}\n`;
    try {
      await this.ensureRoomDir(roomId);
      await appendFile(file, line, 'utf8');
      const info = await stat(file).catch(() => null);
      if (info && info.size > this.maxLogBytes) await this.rotate(roomId);
    } catch (error) {
      log.warn('persistence', `审计写入失败 ${roomId}: ${error?.message ?? error}`);
    }
  }

  async rotate(roomId) {
    const dir = this.roomDir(roomId);
    const file = this.logPath(roomId);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const rotated = join(dir, `events-${stamp}.jsonl`);
    try {
      await rename(file, rotated);
    } catch {
      return;
    }
    log.info('persistence', `审计日志轮转 ${roomId} -> ${rotated}`);
    // 保留最近 rotation 个轮转文件，删更旧的
    try {
      const names = (await readdir(dir)).filter((name) => /^events-.*\.jsonl$/.test(name)).sort();
      while (names.length > this.rotation) {
        const oldest = names.shift();
        await unlink(join(dir, oldest)).catch(() => {});
      }
    } catch {
      /* 清理失败忽略 */
    }
  }

  async readLog(roomId) {
    try {
      const text = await readFile(this.logPath(roomId), 'utf8');
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  // ---------- 快照（原子写：tmp + rename） ----------

  async writeSnapshot(roomId, snapshot) {
    if (!this.ready) return;
    const file = this.snapPath(roomId);
    const tmp = `${file}.tmp`;
    try {
      await this.ensureRoomDir(roomId);
      await writeFile(tmp, JSON.stringify(snapshot), 'utf8');
      await rename(tmp, file);
    } catch (error) {
      log.warn('persistence', `快照写入失败 ${roomId}: ${error?.message ?? error}`);
    }
  }

  async loadSnapshot(roomId) {
    try {
      const text = await readFile(this.snapPath(roomId), 'utf8');
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  async listRoomIds() {
    try {
      const entries = await readdir(this.dir, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch {
      return [];
    }
  }
}
