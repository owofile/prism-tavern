// 真实模型端到端联调。读取 LLM_* 环境变量，未配置则退出 0。
// 运行：npm run check:live
import { createApp } from '../server/app.js';
import { createLlmClient } from '../server/llm.js';

const baseUrl = process.env.LLM_BASE_URL || '';
const apiKey = process.env.LLM_API_KEY || '';
const model = process.env.LLM_MODEL || '';
if (!baseUrl || !apiKey || !model) {
  console.log('LLM_BASE_URL / LLM_API_KEY / LLM_MODEL 未配置，跳过真实模型联调');
  process.exit(0);
}

class Client {
  constructor(ws) {
    this.ws = ws;
    this.queue = [];
    this.waiters = [];
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      const index = this.waiters.findIndex((waiter) => waiter.match(message));
      if (index >= 0) {
        const [waiter] = this.waiters.splice(index, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
        return;
      }
      this.queue.push(message);
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Client(ws)));
      ws.addEventListener('error', () => reject(new Error('connect failed')));
    });
  }

  send(payload) {
    this.ws.send(JSON.stringify(payload));
  }

  waitFor(type, predicate = () => true, timeout = 120000) {
    const match = (message) => message.type === type && predicate(message);
    const found = this.queue.findIndex(match);
    if (found >= 0) return Promise.resolve(this.queue.splice(found, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = {
        match,
        resolve,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((item) => item !== waiter);
          reject(new Error(`timeout waiting ${type}`));
        }, timeout),
      };
      this.waiters.push(waiter);
    });
  }
}

const llm = createLlmClient({ baseUrl, apiKey, model, timeoutMs: 100000 });
const app = await createApp({ port: 0, host: '127.0.0.1', llm, beatWindowMs: 60 });

console.log(`[live] 模型 ${model}，开始联调...`);
const url = `ws://127.0.0.1:${app.port}/ws`;
const a = await Client.connect(url);
const welcome = await (async () => {
  a.send({ type: 'hello', roomId: 'r_live', name: '测试者', sessionId: 'session-live-01' });
  const welcomeMessage = await a.waitFor('welcome');
  a.send({ type: 'resume', lastSeq: 0 });
  return welcomeMessage;
})();

const started = Date.now();
a.send({
  type: 'action.submit',
  actionId: 'ac_live_1',
  actorId: welcome.you.entityId,
  kind: 'speak',
  intent: '我向酒保打听今晚是否有陌生人在打听这间酒馆',
  targets: [],
});

const event = await a.waitFor(
  'event',
  (message) => message.event?.type === 'action_resolved',
);
const elapsed = Date.now() - started;

const mode = event.event?.cause?.mode;
console.log(`[live] 仲裁耗时 ${elapsed}ms，模式 ${mode}`);
console.log(`[live] 叙事: ${event.event?.narration?.text?.slice(0, 160) ?? '(空)'}`);
console.log(`[live] 补丁数: ${event.event?.patch?.length ?? 0}`);

try {
  a.ws.close();
} catch {
  /* 连接可能已断 */
}
await new Promise((resolve) => setTimeout(resolve, 50));
await app.close();
if (mode !== 'model') {
  console.error('[live] 失败：未走模型模式，检查 LLM_BASE_URL 是否可解析且响应 JSON');
  process.exit(1);
}
if (!event.event?.narration?.text) {
  console.error('[live] 失败：模型未返回叙事文本');
  process.exit(1);
}
console.log('[live] 通过：模型模式端到端正常');
process.exit(0);
