// 角色卡解析（L0）：PNG tEXt/iTXt、WEBP 尽力提取、JSON、CHARX(ZIP)。
// 只负责“二进制/JSON -> 标准化结构”，不做运行时注入、不写状态。
import { inflateRawSync, inflateSync } from 'node:zlib';
import { extname } from 'node:path';
import { standardizeEntries } from './worldbook.js';

export class CardError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CardError';
    this.code = code;
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function str(value) {
  return typeof value === 'string' ? value : '';
}

function strArr(value) {
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string').slice(0, 64);
  return typeof value === 'string' ? [value] : [];
}

export function parseCardBuffer(buffer, filename = '') {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new CardError('empty', '文件为空');
  const ext = extname(String(filename)).toLowerCase();

  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return parsePng(buffer);
  if (buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') {
    return parseWebp(buffer);
  }
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) return parseCharx(buffer);

  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return parseCardJson(JSON.parse(text));
    } catch {
      throw new CardError('bad_json', 'JSON 解析失败');
    }
  }
  if (ext === '.json') throw new CardError('bad_json', '不是合法 JSON 文本');
  throw new CardError('unsupported', '无法识别的角色卡格式（支持 PNG / JSON / CHARX / WEBP）');
}

export function parseCardJson(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CardError('bad_card', '角色卡 JSON 必须是对象');
  }
  return normalizeCard(raw);
}

// 标准化：V1 顶层字段，V2/V3 在 data 里；统一到 DOMAIN-MODEL 9 的形状。
export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CardError('bad_card', '角色卡 JSON 必须是对象');
  }
  // 幂等：已是标准化形状（经 /api/cards/parse 返回后回传），直接返回，
  // 否则会把 spec:'v2' 误判成 v1 并丢掉 worldbook。
  if (['v1', 'v2', 'v3'].includes(raw.spec) && Array.isArray(raw.worldbook)) {
    return raw;
  }
  const spec = raw.spec === 'chara_card_v3' ? 'v3' : raw.spec === 'chara_card_v2' ? 'v2' : 'v1';
  const data = spec === 'v1' ? raw : raw.data;
  if (spec !== 'v1' && (!data || typeof data !== 'object')) {
    throw new CardError('bad_card', 'V2/V3 角色卡缺少 data 字段');
  }

  const source = data ?? raw;
  const book =
    source.character_book ??
    (typeof raw.character_book === 'object' ? raw.character_book : null) ??
    (typeof data?.character_book === 'object' ? data.character_book : null);

  return {
    spec,
    name: str(source.name ?? raw.name).trim().slice(0, 24) || '无名者',
    description: str(source.description),
    personality: str(source.personality),
    scenario: str(source.scenario),
    firstMes: str(source.first_mes),
    alternateGreetings: strArr(source.alternate_greetings),
    groupOnlyGreetings: strArr(source.group_only_greetings),
    systemPrompt: str(source.system_prompt),
    postHistoryInstructions: str(source.post_history_instructions),
    tags: strArr(source.tags),
    creator: str(source.creator),
    version: str(source.character_version),
    worldbook: standardizeEntries(book),
  };
}

// ---------- PNG ----------

function* pngChunks(buffer) {
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buffer.length) break;
    yield { type, data: buffer.subarray(start, end) };
    offset = end + 4;
  }
}

function parsePng(buffer) {
  const texts = {};
  for (const chunk of pngChunks(buffer)) {
    if (chunk.type === 'tEXt') {
      const split = chunk.data.indexOf(0);
      if (split < 0) continue;
      const keyword = chunk.data.toString('latin1', 0, split);
      texts[keyword] = chunk.data.toString('latin1', split + 1);
    } else if (chunk.type === 'iTXt') {
      const split = chunk.data.indexOf(0);
      if (split < 0) continue;
      const keyword = chunk.data.toString('latin1', 0, split);
      const compressed = chunk.data[split + 1] === 1;
      let cursor = split + 3;
      const langEnd = chunk.data.indexOf(0, cursor);
      if (langEnd < 0) continue;
      const translatedEnd = chunk.data.indexOf(0, langEnd + 1);
      if (translatedEnd < 0) continue;
      const payload = chunk.data.subarray(translatedEnd + 1);
      try {
        const raw = compressed ? inflateSync(payload).toString('utf8') : payload.toString('utf8');
        texts[keyword] = raw;
      } catch {
        /* 单个块坏不影响整体 */
      }
    }
  }
  const payload = texts.ccv3 ?? texts.chara;
  if (!payload) throw new CardError('png_no_card', 'PNG 中没有 chara/ccv3 文本块');
  return parseCardJson(decodeCharaPayload(payload));
}

// ---------- WEBP（尽力提取） ----------

function parseWebp(buffer) {
  let offset = 12;
  const candidates = [];
  while (offset + 8 <= buffer.length) {
    const type = buffer.toString('latin1', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = Math.min(start + size, buffer.length);
    if (end <= start) break;
    if (type === 'EXIF' || type === 'XMP ' || type === 'tEXt' || type === 'chara') {
      candidates.push(buffer.toString('latin1', start, end));
    }
    offset = end + (size % 2); // RIFF 块按 2 字节对齐
  }
  for (const text of candidates) {
    const found = tryExtractBase64Json(text);
    if (found) return parseCardJson(found);
  }
  throw new CardError('webp_no_card', 'WEBP 中没有找到角色卡数据块');
}

const BASE64_JSON_RE = /[A-Za-z0-9+/]{120,}={0,2}/g;

function tryExtractBase64Json(text) {
  const matches = String(text).match(BASE64_JSON_RE) ?? [];
  for (const candidate of matches) {
    let decoded;
    try {
      decoded = Buffer.from(candidate, 'base64').toString('utf8');
    } catch {
      continue;
    }
    const trimmed = decoded.trim();
    if (trimmed.startsWith('{')) {
      try {
        return JSON.parse(trimmed);
      } catch {
        /* 继续尝试下一个候选 */
      }
    }
  }
  return null;
}

function decodeCharaPayload(payload) {
  const trimmed = String(payload).trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  return tryExtractBase64Json(trimmed) ?? JSON.parse(Buffer.from(trimmed, 'base64').toString('utf8'));
}

// ---------- CHARX（ZIP） ----------

function findEocd(buffer) {
  const from = Math.max(0, buffer.length - 65557);
  for (let offset = buffer.length - 22; offset >= from; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  throw new CardError('zip_eocd', '找不到 ZIP 结束记录');
}

function readZipEntries(buffer) {
  const eocd = findEocd(buffer);
  const count = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  let offset = cdOffset;
  for (let i = 0; i < count && offset + 46 <= buffer.length; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({ name, method, compSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractZipEntry(buffer, entry) {
  const off = entry.localOffset;
  if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) {
    throw new CardError('zip_local', 'ZIP 本地头损坏');
  }
  const nameLen = buffer.readUInt16LE(off + 26);
  const extraLen = buffer.readUInt16LE(off + 28);
  const start = off + 30 + nameLen + extraLen;
  const data = buffer.subarray(start, start + entry.compSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return inflateRawSync(data);
  throw new CardError('zip_method', `不支持的压缩方式: ${entry.method}`);
}

function parseCharx(buffer) {
  const entries = readZipEntries(buffer);
  const cardEntry = entries.find((entry) => entry.name.endsWith('card.json')) ?? entries.find((entry) => entry.name.endsWith('.json'));
  if (!cardEntry) throw new CardError('charx_no_card', 'CHARX 中没有 card.json');
  const text = extractZipEntry(buffer, cardEntry).toString('utf8').replace(/^\uFEFF/, '').trim();
  if (!text.startsWith('{')) throw new CardError('charx_bad', 'card.json 不是合法 JSON');
  return parseCardJson(JSON.parse(text));
}
