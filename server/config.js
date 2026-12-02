// 运行配置：环境变量优先；无环境变量时读项目根 .env（零依赖，key 不入库）；再缺省用内置默认。
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// 加载项目根 .env（若存在），已存在的环境变量优先，不覆盖。
const __root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const __envPath = resolve(__root, '.env');
if (existsSync(__envPath)) {
  for (const line of readFileSync(__envPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (k && !(k in process.env)) process.env[k] = v;
  }
}

const env = process.env;

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  port: num(env.PORT, 8787),
  host: env.HOST || '127.0.0.1',
  // 心跳只用于判定连接存活，事件一致性由 seq 保证（DOC-04 4.4）
  heartbeatMs: num(env.HEARTBEAT_MS, 30000),
  // beat 窗口：窗口内提交的动作合并为一次仲裁（DOC-04 4.3）
  beatWindowMs: num(env.BEAT_WINDOW_MS, 1200),
  contextBudget: num(env.CONTEXT_BUDGET, 3000),
  llm: {
    baseUrl: env.LLM_BASE_URL || '',
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || '',
    timeoutMs: num(env.LLM_TIMEOUT_MS, 30000),
  },
  rateLimit: {
    capacity: num(env.RATE_LIMIT_CAPACITY, 30),
    refillPerSec: num(env.RATE_LIMIT_REFILL, 10),
  },
  cardParseLimitBytes: num(env.CARD_PARSE_LIMIT_BYTES, 4 * 1024 * 1024),
  // 日志：LOG_DIR 未设置时由 index 落到项目根 logs/ 目录
  logDir: env.LOG_DIR || '',
  logLevel: env.LOG_LEVEL || 'info',
  logMaxBytes: num(env.LOG_MAX_BYTES, 5 * 1024 * 1024),
  logRotation: num(env.LOG_ROTATION, 5),
  // 审计与备份（M7）：DATA_DIR 未设置时由 app/index 落到项目根 data/ 目录
  dataDir: env.DATA_DIR || '',
  snapshotIntervalMs: num(env.SNAPSHOT_INTERVAL_MS, 30000),
  maxLogBytes: num(env.MAX_LOG_BYTES, 5 * 1024 * 1024),
  rotation: num(env.LOG_ROTATION, 3),
  room: {
    defaultId: env.ROOM_ID || 'r_tavern',
    token: env.ROOM_TOKEN || '',
  },
  // GM 观测台：未设 OBSERVATORY_TOKEN 时 /api/ai-calls 与 /admin 默认关闭（防 prompt/私藏泄露）
  observatory: {
    token: env.OBSERVATORY_TOKEN || '',
  },
};
