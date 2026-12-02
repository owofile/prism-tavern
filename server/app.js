// HTTP 层：静态文件 + 健康检查 + WebSocket 升级（零依赖）。
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachWebSocket } from './ws.js';
import { Hub } from './hub.js';
import { Persistence } from './persistence.js';
import { parseCardBuffer, parseCardJson, CardError } from './cards.js';
import { presetList } from './worldviews.js';
import { aiPersonalityList } from './ai-mate.js';
import { createLlmManager } from './llm-manager.js';
import { createNarratorPresets } from './narrator-presets.js';
import { createWorldTemplates } from './world-templates.js';
import { createAiTelemetry } from './ai-telemetry.js';
import { config } from './config.js';

const PUBLIC_DIR = resolve(fileURLToPath(new URL('../public', import.meta.url)));
// DOC-17 素材：world-assets 在项目根、未进 git、会持续增大，用别名暴露给前端（零复制）。
// 前端引用 /art/abyss/characters/char-01-riko.png 即映射到 world-assets/abyss/...。
const ASSETS_DIR = resolve(fileURLToPath(new URL('../../world-assets', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// 静态路径解析（可测纯函数）：/art/* 映射到 world-assets，其余映射到 public。
// 返回 { filePath, root } 或 { forbidden: true }（越界）。
export function resolveStaticPath(pathname) {
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  let root = PUBLIC_DIR;
  let rel = pathname;
  if (pathname.startsWith('/art/')) {
    root = ASSETS_DIR;
    rel = pathname.slice('/art/'.length);
  }
  const filePath = resolve(join(root, rel));
  if (filePath !== root && !filePath.startsWith(root + sep)) {
    return { forbidden: true };
  }
  return { filePath, root };
}

async function serveStatic(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    sendJson(res, 400, { error: 'bad_path' });
    return;
  }
  const { filePath, forbidden } = resolveStaticPath(pathname);  if (forbidden) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not-file');
    const data = await readFile(filePath);
    res.writeHead(200, {
      'content-type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-store',
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: 'not_found', path: pathname });
  }
}

export function createApp({
  port = 0,
  host = '127.0.0.1',
  llm = null,
  telemetry = null,
  beatWindowMs = config.beatWindowMs,
  roomToken = config.room.token,
  defaultRoomId = config.room.defaultId,
  contextBudget = config.contextBudget,
  rateLimit = config.rateLimit,
  cardParseLimitBytes = config.cardParseLimitBytes,
  dataDir = null,
  snapshotIntervalMs = config.snapshotIntervalMs,
  maxLogBytes = config.maxLogBytes,
  rotation = config.rotation,
} = {}) {
  const persistence = dataDir
    ? new Persistence({ dir: dataDir, snapshotIntervalMs, maxLogBytes, rotation })
    : null;
  // LLM：外部传入 manager 则复用；否则建空 manager（无 key，仲裁走规则降级）。
  // telemetry 必须与 llm 的 onCall 同一实例：优先用外部传入（index.js 已先建并注入 onCall）。
  const tel = telemetry || createAiTelemetry({ dataDir });
  const llmManager = llm && typeof llm.get === 'function' ? llm : createLlmManager({ dataDir, fallback: {}, onCall: tel.onCall });
  const narratorPresets = createNarratorPresets({ dataDir });
  const worldTemplates = createWorldTemplates({ dataDir });
  const hub = new Hub({ llm: llmManager, narratorPresets, worldTemplates, telemetry: tel, roomToken, defaultRoomId, beatWindowMs, contextBudget, rateLimit, persistence });

  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          uptime: Math.round(process.uptime()),
          llm: { available: Boolean(llmManager.enabled), model: llmManager.model ?? '' },
          ...hub.stats(),
        });
        return;
      }
      if (pathname === '/api/config') {
        sendJson(res, 200, {
          llmAvailable: Boolean(llmManager.enabled),
          beatWindowMs,
          defaultRoomId,
        });
        return;
      }
      // 大厅房间列表（脱敏）：活动 + 持久化房间，供入场页浏览选房。
      if (pathname === '/api/rooms' && req.method === 'GET') {
        sendJson(res, 200, { rooms: hub.listRooms() });
        return;
      }
      // LLM 配置管理（L4）：读取 / 更新 / 测试 / 预设 / 角色
      if (pathname === '/api/llm' && req.method === 'GET') {
        sendJson(res, 200, llmManager.get());
        return;
      }
      if (pathname === '/api/llm/roles' && req.method === 'GET') {
        sendJson(res, 200, { roles: llmManager.listRoles() });
        return;
      }
      if (pathname === '/api/llm/presets' && req.method === 'GET') {
        sendJson(res, 200, { presets: llmManager.listPresets() });
        return;
      }
      if (pathname === '/api/worldview/presets' && req.method === 'GET') {
        sendJson(res, 200, { presets: presetList() });
        return;
      }
      // AI 队友角色模板列表（脱敏，供前端下拉分组：通用性格 / 致敬角色）
      if (pathname === '/api/ai-personalities' && req.method === 'GET') {
        sendJson(res, 200, { personalities: aiPersonalityList() });
        return;
      }
      if (pathname === '/api/llm' && req.method === 'PUT') {
        let body;
        try {
          body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        if (!body || typeof body !== 'object') {
          sendJson(res, 400, { error: 'bad_body' });
          return;
        }
        sendJson(res, 200, llmManager.set(body));
        return;
      }
      if (pathname === '/api/llm/test' && req.method === 'POST') {
        let body;
        try {
          body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        const result = await llmManager.test(body ?? {});
        sendJson(res, 200, result);
        return;
      }
      // 叙事预设：主 API 的提示词预设，全员可管理。
      if (pathname === '/api/narrator-presets' && req.method === 'GET') {
        sendJson(res, 200, { presets: narratorPresets.list() });
        return;
      }
      if (pathname === '/api/narrator-presets' && req.method === 'PUT') {
        let body;
        try {
          body = JSON.parse((await readBody(req, 128 * 1024)).toString('utf8') || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        if (!body || typeof body !== 'object' || !body.id) {
          sendJson(res, 400, { error: 'bad_body' });
          return;
        }
        try {
          sendJson(res, 200, { preset: narratorPresets.set(body.id, body) });
        } catch (error) {
          sendJson(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }
      if (pathname === '/api/narrator-presets' && req.method === 'POST') {
        let body;
        try {
          body = JSON.parse((await readBody(req, 128 * 1024)).toString('utf8') || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        try {
          sendJson(res, 200, { preset: narratorPresets.add(body) });
        } catch (error) {
          sendJson(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }
      if (pathname === '/api/narrator-presets' && req.method === 'DELETE') {
        let body;
        try {
          body = JSON.parse((await readBody(req, 128 * 1024)).toString('utf8') || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        if (!body || typeof body !== 'object' || !body.id) {
          sendJson(res, 400, { error: 'bad_body' });
          return;
        }
        try {
          narratorPresets.remove(body.id);
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 400, { error: String(error?.message ?? error) });
        }
        return;
      }
      // GM 观测台：AI 调用/流程遥测查询。未配 OBSERVATORY_TOKEN 时默认关闭（防 prompt/私藏泄露）。
      if (pathname === '/api/ai-calls' && req.method === 'GET') {
        const token = config.observatory?.token;
        if (!token) {
          sendJson(res, 403, { error: 'observatory_disabled' });
          return;
        }
        const q = new URL(req.url, 'http://localhost').searchParams;
        if (q.get('token') !== token) {
          sendJson(res, 403, { error: 'bad_token' });
          return;
        }
        const data = tel.recent({
          roomId: q.get('roomId') || null,
          kind: q.get('kind') || null,
          role: q.get('role') || null,
          after: Number(q.get('after') || 0),
          limit: Math.min(300, Number(q.get('limit') || 120)),
        });
        data.stats = tel.stats({ roomId: q.get('roomId') || null });
        data.rooms = tel.rooms();
        sendJson(res, 200, data);
        return;
      }
      if (pathname === '/api/cards/parse' && req.method === 'POST') {
        let body;
        try {
          body = await readBody(req, cardParseLimitBytes);
        } catch (error) {
          sendJson(res, 413, { error: error.message === 'body_too_large' ? 'body_too_large' : 'bad_request' });
          return;
        }
        let payload;
        try {
          payload = JSON.parse(body.toString('utf8') || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        try {
          let card;
          if (typeof payload.json === 'object' && payload.json !== null) {
            card = parseCardJson(payload.json);
          } else if (typeof payload.dataBase64 === 'string' && payload.dataBase64.length) {
            const buffer = Buffer.from(payload.dataBase64, 'base64');
            card = parseCardBuffer(buffer, String(payload.filename ?? ''));
          } else {
            sendJson(res, 400, { error: 'missing_payload', message: '需要 json 或 dataBase64' });
            return;
          }
          sendJson(res, 200, card);
        } catch (error) {
          if (error instanceof CardError) {
            sendJson(res, 400, { error: error.code, message: error.message });
          } else {
            sendJson(res, 400, { error: 'card_parse_failed', message: error.message });
          }
        }
        return;
      }
      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'unknown_api' });
        return;
      }
      await serveStatic(req, res);
    } catch {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
      else res.end();
    }
  });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws')) {
      socket.destroy();
      return;
    }
    const conn = attachWebSocket(req, socket, head);
    if (conn) hub.handleConnection(conn);
  });

  return (async () => {
    await hub.init();
    return new Promise((resolvePromise, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolvePromise({
          server,
          hub,
          persistence,
          port: server.address().port,
          close: async () => {
            await hub.close();
            await new Promise((done) => server.close(() => done()));
          },
        });
      });
    });
  })();
}
