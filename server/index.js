// 入口：单进程承载 static / ws / state / llm。
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { createLlmManager } from './llm-manager.js';
import { createAiTelemetry } from './ai-telemetry.js';
import { config } from './config.js';
import { configureLogger, flushLog } from './logger.js';

// 数据目录：优先环境变量，否则项目根 data/（M7 审计与备份）
const dataDir = config.dataDir || resolve(fileURLToPath(new URL('../data', import.meta.url)));
// 日志目录：优先环境变量，否则项目根 logs/
const logDir = config.logDir || resolve(fileURLToPath(new URL('../logs', import.meta.url)));
configureLogger({ dir: logDir, level: config.logLevel, maxBytes: config.logMaxBytes, rotation: config.logRotation });

// 遥测：LLM 与流程事件观测（观测台）。必须在建 llm 前创建，使 onCall 与 hub/room 共用同一实例。
const telemetry = createAiTelemetry({ dataDir });
// LLM：可动态配置的 manager（持久化 + 预设 + 测试），仲裁即时跟随；onCall 接到遥测。
const llm = createLlmManager({ dataDir, fallback: config.llm, onCall: telemetry.onCall });

const app = await createApp({ port: config.port, host: config.host, llm, telemetry, dataDir });
app.hub.startHeartbeat(config.heartbeatMs);

const shown = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
console.log(`棱镜酒馆 Prism Tavern 已启动: http://${shown}:${app.port}`);
console.log(`房间: ${config.room.defaultId}${config.room.token ? '（需要口令）' : '（开放）'}`);
console.log(`模型: ${llm.enabled ? `${llm.model} -> 已启用` : '未配置，仲裁走规则降级'}`);
console.log(`持久化: ${dataDir}（快照间隔 ${config.snapshotIntervalMs}ms）`);
console.log(`日志: ${logDir}\\prism.log（级别 ${config.logLevel}，轮转 ${config.logRotation}）`);
console.log('按 Ctrl+C 退出');

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await app.close();
  await flushLog();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
