// 预设世界观角色卡：内置预设列表、查找、属性模板合法性、一键应用（免 LLM 生成）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';
import { PRESET_WORLDVIEWS, presetById, presetList } from '../server/worldviews.js';
import { validateAttributeTemplate } from '../server/attributes.js';
import { validateGeneratedWorldbook, WORLDBOOK_MIN_ENTRIES } from '../server/worldbook-gen.js';

function makeRoom() {
  const room = new Room({ id: 'r_wp', sequencer: new Sequencer({}) });
  const { member: host } = room.addMember({ sessionId: 's_host', name: '房主' });
  const { member: player } = room.addMember({ sessionId: 's_p1', name: '爱丽丝' });
  return { room, host, player };
}

function capture(member) {
  const messages = [];
  member.send = (message) => messages.push(message);
  return messages;
}

test('预设列表脱敏：仅 id/name/desc，不下发 card/attributes', () => {
  const list = presetList();
  assert.ok(list.length >= 2, '至少 2 个预设');
  for (const p of list) {
    assert.equal(typeof p.id, 'string');
    assert.equal(typeof p.name, 'string');
    assert.equal(typeof p.desc, 'string');
    assert.equal(p.card, undefined, '不下发完整卡');
    assert.equal(p.attributes, undefined, '不下发属性维度');
  }
});

test('presetById：命中与未知', () => {
  const p = presetById('prism-tavern');
  assert.ok(p);
  assert.equal(p.attributePoints, 27);
  assert.equal(presetById('nope'), null);
});

test('所有预设的属性模板均合法（可被 validateAttributeTemplate 接受）', () => {
  for (const preset of PRESET_WORLDVIEWS) {
    const t = validateAttributeTemplate({ attributes: preset.attributes, attributePoints: preset.attributePoints });
    assert.ok(t.attributes.length >= 3 && t.attributes.length <= 8, `${preset.id} 维度数`);
  }
});

test('预设世界书符合规范：>=12 条、分类齐全、含 GM 私藏（secret）分层、NPC>=3', () => {
  // 丰富化分步推进：先棱镜酒馆，后青冥仙域。只校验已带 worldbook 的预设；至少一个预设已丰富。
  const enriched = PRESET_WORLDVIEWS.filter((p) => (p.card?.worldbook?.length ?? 0) > 0);
  assert.ok(enriched.length >= 1, '至少一个预设已丰富化（带 worldbook）');
  for (const preset of enriched) {
    const book = validateGeneratedWorldbook({
      name: preset.card.data.name,
      scenario: preset.card.data.scenario,
      entries: preset.card.worldbook ?? [],
      npcs: preset.card?.npcs ?? [],
      storyline: preset.card?.storyline ?? '',
    });
    assert.ok(book.entries.length >= WORLDBOOK_MIN_ENTRIES, `${preset.id} 条数 ${book.entries.length}`);
    assert.ok(book.npcs.length >= 3, `${preset.id} NPC ${book.npcs.length}`);
    assert.ok(book.entries.some((e) => e.layer === 'secret'), `${preset.id} 含 GM 私藏`);
    assert.ok(book.storyline, `${preset.id} 含主线钩子`);
  }
});

test('applyWorldviewPreset：host 应用 -> 即点即用，固定属性就位直接进入 creating', async () => {
  const { room, host } = makeRoom();
  const sent = capture(host);
  const ok = room.applyWorldviewPreset(host, 'prism-tavern');
  assert.equal(ok, true);
  assert.equal(room.state.phase, 'creating', '即点即用直接进入捏角色');
  assert.equal(room.state.worldview.name, '棱镜酒馆 · 边境小镇');
  assert.ok(room.state.worldview.worldbook.length >= 12, '世界书就位（>=12 条）');
  // 预设自带固定属性，无需 AI/等待
  assert.ok(room.state.worldview.attributes && room.state.worldview.attributes.length >= 3, '属性已就位');
  assert.equal(room.state.worldview.attributePoints, 27);
  assert.ok(sent.some((m) => m.type === 'worldview.attributes.ready' && m.source === 'preset'), '立即下发固定属性模板');
  // NPC 档案安装：至少 3 位要人
  const npcs = Object.values(room.state.entities).filter((e) => e.kind === 'npc');
  assert.ok(npcs.length >= 3, `NPC 数 ${npcs.length}`);
  // 预设不应触发 AI 属性生成（不进入 worldbook 等待）
  assert.ok(!sent.some((m) => m.type === 'worldview.attributes.generating'), '不走 AI 生成');
});

test('applyWorldviewPreset：非 host 拒绝；未知预设拒绝；playing 阶段拒绝', () => {
  const { room, host, player } = makeRoom();
  assert.ok(!room.applyWorldviewPreset(player, 'prism-tavern'), '非 host 拒绝');
  assert.ok(!room.applyWorldviewPreset(host, 'nope'), '未知预设拒绝');
  room.state.phase = 'playing';
  assert.ok(!room.applyWorldviewPreset(host, 'prism-tavern'), 'playing 阶段拒绝');
});
