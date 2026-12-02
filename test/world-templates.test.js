// 世界模板：提取->保存->载入复用（属性齐全即点即用、不调 LLM；缺属性回 worldbook 等生成）->删除。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';
import { createWorldTemplates } from '../server/world-templates.js';

function buildRoom(llm = null) {
  const room = new Room({ id: 'r_wt', llm, sequencer: new Sequencer({}), contextBudget: 3000 });
  const { member: host } = room.addMember({ sessionId: 'h', name: '房主' });
  return { room, host };
}

// 造一个带完整地基的世界（regions/attributes/npc）
function makeRichWorld(room) {
  room.state.worldview = { name: '苍月岛', scenario: '海雾笼罩的孤岛仙门。', systemPrompt: '说书人。', goal: '寻回失踪师姐。' };
  const regions = {
    shore: { id: 'shore', name: '雾隐滩', connectsTo: ['grove'], desc: '退潮后的黑沙滩。' },
    grove: { id: 'grove', name: '竹林', connectsTo: [], desc: '风声簌簌。' },
  };
  room.installWorldbookArtifacts({
    entries: [{ id: 'g', category: '总纲', keys: ['苍月'], content: '总纲', constant: true, layer: 'public' }],
    npcs: [{ name: '守滩人', regionId: 'shore', story: '沉默的老者', memories: [{ category: '初见', text: '他盯着你的剑。', tags: ['剑'] }] }],
    storyline: '师姐失踪于竹林深处。',
    regions,
    startRegion: 'shore',
  });
  room.state.worldview.attributes = [
    { id: 'ling', label: '灵根', min: 1, max: 20, cost: 'linear' },
    { id: 'jian', label: '剑意', min: 1, max: 20, cost: 'linear' },
    { id: 'qi', label: '气血', min: 1, max: 20, cost: 'linear' },
  ];
  room.state.worldview.attributePoints = 30;
}

test('保存当前世界 -> 列表含地基统计', () => {
  const wt = createWorldTemplates({ dataDir: null });
  const { room, host } = buildRoom();
  room.worldTemplates = wt;
  makeRichWorld(room);
  const tpl = room.saveWorldTemplate(host, '苍月岛');
  assert.ok(tpl.id, '返回模板 id');
  const list = wt.list();
  const found = list.find((x) => x.id === tpl.id);
  assert.equal(found.name, '苍月岛');
  assert.equal(found.hasAttributes, true, '标记有属性');
  assert.equal(found.regionCount, 2, '区域数');
  assert.equal(found.npcCount, 1, 'NPC 数');
});

test('载入世界模板：属性齐全 -> 直接 creating，绝不触发 LLM 生成属性', () => {
  const wt = createWorldTemplates({ dataDir: null });
  const src = buildRoom();
  src.room.worldTemplates = wt;
  makeRichWorld(src.room);
  const tpl = src.room.saveWorldTemplate(src.host);

  // 目标房：llm.chatJson 一旦被调用即抛（证明复用没走 AI）
  const boom = { role: () => ({ enabled: true, chatJson: async () => { throw new Error('SHOULD-NOT-CALL-LLM'); } }), chatJson: async () => { throw new Error('SHOULD-NOT-CALL-LLM'); } };
  const dst = buildRoom(boom);
  dst.room.worldTemplates = wt;
  assert.equal(dst.room.applyWorldTemplate(dst.host, tpl.id), true);
  assert.equal(dst.room.state.phase, 'creating', '即点即用进 creating');
  assert.equal(dst.room.state.worldview.name, '苍月岛');
  assert.equal(dst.room.state.worldview.attributes.length, 3, '属性复用');
  assert.equal(dst.room.state.worldview.attributePoints, 30);
  assert.ok(dst.room.state.regions.shore && !dst.room.state.regions.hall, '地图复用替换');
  const npc = Object.values(dst.room.state.entities).find((e) => e.name === '守滩人');
  assert.ok(npc && npc.story === '沉默的老者', 'NPC + story 重建');
  assert.equal(npc.regionId, 'shore', 'NPC 落位世界区域');
});

test('载入缺属性的模板 -> 回 worldbook 阶段等待生成', () => {
  const wt = createWorldTemplates({ dataDir: null });
  const src = buildRoom();
  src.room.worldTemplates = wt;
  makeRichWorld(src.room);
  const tpl = src.room.saveWorldTemplate(src.host);
  tpl.attributes = null; // 模拟缺属性
  const dst = buildRoom();
  dst.room.worldTemplates = wt;
  assert.equal(dst.room.applyWorldTemplate(dst.host, tpl.id), true);
  assert.equal(dst.room.state.phase, 'worldbook', '缺属性回等待准备');
  assert.equal(dst.room.state.worldview.attributes, null);
});

test('删除模板 + 未知模板拒绝 + 非房主拒绝', () => {
  const wt = createWorldTemplates({ dataDir: null });
  const src = buildRoom();
  src.room.worldTemplates = wt;
  makeRichWorld(src.room);
  const tpl = src.room.saveWorldTemplate(src.host);
  assert.ok(wt.get(tpl.id));
  assert.equal(src.room.deleteWorldTemplate(src.host, 'nope'), false || undefined, '未知删除不报错地返回');
  assert.equal(wt.remove(tpl.id), true);
  assert.equal(wt.get(tpl.id), null, '已删');
  // 非房主保存被拒
  const { player } = (() => { const r = buildRoom(); return { player: r.room.addMember({ sessionId: 'p', name: '玩家' }).member }; })();
  const room2 = buildRoom();
  room2.room.worldTemplates = wt;
  assert.ok(!room2.room.saveWorldTemplate(player, 'x'), '非 host 保存被拒');
});
