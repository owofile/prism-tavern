// 世界观一致性：世界书区域地图 -> 替换硬编码酒馆 -> NPC 落位 -> 重换即重建 -> 注入主 API 上下文。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';
import { assembleContext } from '../server/context.js';
import { normalizeRegions } from '../server/worldbook-gen.js';

function mockWbJson(name, regions) {
  const entries = [
    { id: 'g', category: '总纲', keys: ['x'], content: '总纲', constant: true, priority: 9999, layer: 'public' },
    { id: 'a1', category: '区域', keys: ['a'], content: 'A' },
    { id: 'a2', category: '区域', keys: ['b'], content: 'B' },
    { id: 'f', category: '势力', keys: ['f'], content: '势力' },
    { id: 'n1', category: 'npc', keys: ['n1'], content: 'N1' },
    { id: 'n2', category: 'npc', keys: ['n2'], content: 'N2' },
    { id: 'n3', category: 'npc', keys: ['n3'], content: 'N3' },
    { id: 'i', category: '物品', keys: ['i'], content: '物' },
    { id: 'k', category: '规则', keys: ['k'], content: '规' },
    { id: 'h', category: '历史', keys: ['h'], content: '历', layer: 'secret' },
    { id: 'h2', category: '历史', keys: ['h2'], content: '历2' },
    { id: 'x', category: '区域', keys: ['c'], content: 'C' },
  ];
  const npcs = [
    { name: `${name}-甲`, regionId: regions[0]?.id, story: '甲', memories: [{ category: '初见', text: 'm', tags: ['甲'] }] },
    { name: `${name}-乙`, regionId: regions[1]?.id, story: '乙', memories: [{ category: '初见', text: 'm', tags: ['乙'] }] },
    { name: `${name}-丙`, regionId: regions[0]?.id, story: '丙', memories: [{ category: '初见', text: 'm', tags: ['丙'] }] },
  ];
  return JSON.stringify({ name, scenario: `${name}的世界`, systemPrompt: 'gm', goal: 'g', storyline: 's', entries, npcs, regions, startRegion: regions[0]?.id });
}

function chatReturning(json) {
  return { chatJson: async () => ({ content: json }) };
}

function makeRoom() {
  const room = new Room({ id: 'r_map', sequencer: new Sequencer({}), contextBudget: 3000 });
  const { member: host } = room.addMember({ sessionId: 'h', name: '房主' });
  return { room, host };
}

test('normalizeRegions：双向连接补全 + 孤立区挂到 start + 非法 id 过滤', () => {
  const { regions, startRegion } = normalizeRegions(
    [
      { id: 'Gate', name: '山门', connectsTo: ['peak'] },
      { id: 'peak', name: '主峰', connectsTo: [] },
      { id: 'orphan', name: '孤岛', connectsTo: [] },
      { id: '', name: '无效' },
    ],
    'GATE',
  );
  assert.equal(startRegion, 'gate', 'startRegion 规范化且存在');
  assert.ok(regions.gate.connectsTo.includes('peak') && regions.peak.connectsTo.includes('gate'), '双向');
  assert.ok(regions.orphan.connectsTo.includes('gate'), '孤立区挂到 start');
  assert.ok(!regions[''], '空 id 被过滤');
});

test('世界书生成 -> 地图替换硬编码酒馆 + startRegion 生效 + NPC 落位', async () => {
  const { room, host } = makeRoom();
  assert.ok(room.state.regions.hall, '初始默认区域存在');
  const json = mockWbJson('井底苍穹', [
    { id: 'silt', name: '井底淤泥', connectsTo: ['wall'] },
    { id: 'wall', name: '湿滑岩壁', connectsTo: [] },
    { id: 'river', name: '暗河', connectsTo: [] },
  ]);
  const parsed = JSON.parse(json);
  room.state.worldview = { name: '井底苍穹' };
  const { regions, startRegion } = normalizeRegions(parsed.regions, parsed.startRegion);
  room.installWorldbookArtifacts({ entries: parsed.entries, npcs: parsed.npcs, regions, startRegion });
  assert.equal(room.state.regions.hall, undefined, '硬编码酒馆大厅已被替换');
  assert.ok(room.state.regions.silt && room.state.regions.wall && room.state.regions.river, '世界书区域落地');
  assert.equal(room.state.startRegion, 'silt', 'startRegion = 井底淤泥');
  const npcNames = Object.values(room.state.entities).filter((e) => e.kind === 'npc').map((e) => e.name);
  assert.ok(npcNames.includes('井底苍穹-甲'), 'NPC 生成');
  const jia = Object.values(room.state.entities).find((e) => e.name === '井底苍穹-甲');
  assert.equal(jia.flags.wb, true, 'NPC 标记为世界书产物');
});

test('换新世界观卡：旧 NPC 清除、新地图重建、玩家保留并迁到起始区', async () => {
  const { room, host } = makeRoom();
  // 第一版世界书
  room.state.worldview = { name: 'v1' };
  const r1 = normalizeRegions([{ id: 'a', name: 'A区', connectsTo: ['b'] }, { id: 'b', name: 'B区', connectsTo: [] }], 'a');
  room.installWorldbookArtifacts({ entries: [], npcs: [{ name: '旧甲', regionId: 'a', memories: [] }], regions: r1.regions, startRegion: r1.startRegion });
  const hostEntity = room.state.entities[host.entityId];
  assert.equal(hostEntity.regionId, 'a');
  // 第二版世界书（不同地图）
  room.state.worldview = { name: 'v2' };
  const r2 = normalizeRegions([{ id: 'x', name: 'X地', connectsTo: [] }, { id: 'y', name: 'Y地', connectsTo: [] }], 'x');
  room.installWorldbookArtifacts({ entries: [], npcs: [{ name: '新甲', regionId: 'x', memories: [] }], regions: r2.regions, startRegion: r2.startRegion });
  assert.ok(!room.state.regions.a && !room.state.regions.b, '旧区域被替换');
  assert.ok(room.state.regions.x && room.state.regions.y, '新区域生效');
  const npcNames = Object.values(room.state.entities).filter((e) => e.kind === 'npc').map((e) => e.name);
  assert.ok(!npcNames.includes('旧甲'), '旧世界书 NPC 已清除');
  assert.ok(npcNames.includes('新甲'), '新世界书 NPC 就位');
  assert.equal(hostEntity.regionId, 'x', '玩家迁到新起始区');
});

test('assembleContext 注入地图：当前所在 / 可前往 / 世界区域（真实地图）', () => {
  const { room, host } = makeRoom();
  room.state.worldview = { name: '青冥' };
  const r = normalizeRegions([{ id: 'gate', name: '山门', connectsTo: ['peak'], desc: '云海' }, { id: 'peak', name: '主峰', connectsTo: [], desc: '丹墀' }], 'gate');
  room.installWorldbookArtifacts({ entries: [], npcs: [], regions: r.regions, startRegion: r.startRegion });
  const ctx = assembleContext({ state: room.state, viewer: { entityId: host.entityId, role: 'host' }, events: [], actions: [], worldview: room.state.worldview });
  assert.ok(ctx.text.includes('【地图】'), '含地图块');
  assert.ok(ctx.text.includes('山门'), '含当前所在名');
  assert.ok(ctx.text.includes('可前往') && ctx.text.includes('主峰'), '含可前往');
  assert.ok(ctx.text.includes('世界区域'), '真实地图枚举全图');
});
