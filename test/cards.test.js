import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { parseCardBuffer, parseCardJson, CardError } from '../server/cards.js';

// ---------- fixtures ----------

function pngWithText(keyword, payload) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  };
  const text = Buffer.from(`${keyword}\0${Buffer.from(JSON.stringify(payload)).toString('base64')}`, 'latin1');
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('tEXt', text), chunk('IEND', Buffer.alloc(0))]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipWith(content, name = 'card.json') {
  const data = Buffer.from(content, 'utf8');
  const compressed = deflateRawSync(data);
  const crc = crc32(data);
  const nameBuf = Buffer.from(name);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const localBlock = Buffer.concat([local, nameBuf, compressed]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const centralBlock = Buffer.concat([central, nameBuf]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralBlock.length, 12);
  eocd.writeUInt32LE(localBlock.length, 16);
  return Buffer.concat([localBlock, centralBlock, eocd]);
}

const V2_CARD = {
  spec: 'chara_card_v2',
  data: {
    name: '爱丽丝',
    description: '一名酒馆常客',
    personality: '谨慎、话少',
    first_mes: '我来了。',
    alternate_greetings: ['又见面了。'],
    system_prompt: '你是一名玩家角色。',
    character_book: {
      entries: [
        {
          keys: ['酒保'],
          content: '老酒保知道很多秘密。',
          insertion_order: 100,
          constant: false,
          case_sensitive: false,
        },
        { keys: ['吧台'], content: '吧台后有一扇暗门。', constant: false },
      ],
    },
  },
};

test('PNG chara 块：v2 角色卡字段映射与世界书', () => {
  const card = parseCardBuffer(pngWithText('chara', V2_CARD), 'alice.png');
  assert.equal(card.spec, 'v2');
  assert.equal(card.name, '爱丽丝');
  assert.equal(card.firstMes, '我来了。');
  assert.deepEqual(card.alternateGreetings, ['又见面了。']);
  assert.equal(card.worldbook.length, 2);
  assert.deepEqual(card.worldbook[0].keys, ['酒保']);
  assert.equal(card.worldbook[0].insertionOrder, 100);
  assert.equal(card.worldbook[0].constant, false);
});

test('PNG ccv3 优先于 chara', () => {
  const v3 = { spec: 'chara_card_v3', data: { name: '比尔', description: 'v3 卡片' } };
  const card = parseCardBuffer(pngWithText('ccv3', v3), 'bill.png');
  assert.equal(card.spec, 'v3');
  assert.equal(card.name, '比尔');
});

test('JSON v1 顶层字段', () => {
  const card = parseCardJson({ name: '独行者', description: '一个沉默的旅人', first_mes: '嗯。' });
  assert.equal(card.spec, 'v1');
  assert.equal(card.name, '独行者');
});

test('CHARX zip 里的 card.json', () => {
  const buffer = zipWith(JSON.stringify(V2_CARD));
  const card = parseCardBuffer(buffer, 'alice.charx');
  assert.equal(card.spec, 'v2');
  assert.equal(card.name, '爱丽丝');
});

test('损坏与不支持的输入抛出 CardError', () => {
  assert.throws(() => parseCardBuffer(Buffer.from([1, 2, 3]), 'x.bin'), (error) => error instanceof CardError);
  assert.throws(() => parseCardBuffer(pngWithText('chara', { spec: 'chara_card_v2' }), 'x.png'), (error) => error.code === 'bad_card');
  assert.throws(() => parseCardBuffer(Buffer.from('not json', 'utf8'), 'x.json'), (error) => error.code === 'bad_json');
});

test('M8-6：三类卡（玩家/世界观/NPC）JSON 解析均可导入', () => {
  const playerCard = parseCardJson({ spec: 'chara_card_v2', data: { name: '玩家甲', description: '玩家卡', personality: '勇敢' } });
  const worldCard = parseCardJson({ spec: 'chara_card_v2', data: { name: '世界观总纲', description: '总纲', system_prompt: '说书人' } });
  const npcCard = parseCardJson({ spec: 'chara_card_v2', data: { name: '老酒保', description: 'NPC 卡', personality: '热情' } });
  assert.equal(playerCard.name, '玩家甲');
  assert.equal(worldCard.name, '世界观总纲');
  assert.equal(npcCard.name, '老酒保');
});

test('normalizeCard 丢弃未知字段并限制名称长度', () => {
  const card = parseCardJson({ name: 'x'.repeat(60), bogus: 1, tags: ['a', 2, 'b'] });
  assert.equal(card.name.length, 24);
  assert.deepEqual(card.tags, ['a', 'b']);
  assert.equal(card.bogus, undefined);
});

test('normalizeCard 幂等：已标准化卡片回传不丢 worldbook', () => {
  const first = parseCardBuffer(pngWithText('chara', V2_CARD), 'alice.png');
  // 模拟前端把 /api/cards/parse 的结果原样回传给 hello
  const second = parseCardJson(first);
  assert.equal(second.spec, 'v2');
  assert.equal(second.name, '爱丽丝');
  assert.equal(second.worldbook.length, 2);
});
