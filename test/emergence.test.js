// 世界涌现：validateEmerge 校验(孤岛/非法/上限/落位)、applyEmerge 落地(双向/记忆)、commitEmerge 按检定采纳。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';
import { validateEmerge, applyEmerge } from '../server/emergence.js';
import { createRoomState, createEntity } from '../server/state.js';

function stateWithRegions() {
  const state = createRoomState('r_em');
  const host = createEntity(state, { name: '主角', kind: 'player', regionId: 'hall' });
  return { state, host };
}

test('validateEmerge：孤岛新区域(无连接)被拒；合法区域接回已有地图', () => {
  const { state } = stateWithRegions();
  const r = validateEmerge(
    { regions: [
      { id: 'forest', name: '迷雾林', connectsTo: ['hall'] },
      { id: 'orphan', name: '孤岛', connectsTo: ['nowhere'] },
    ] },
    state,
  );
  assert.ok(r.regions.some((x) => x.id === 'forest'), '合法区域通过');
  assert.ok(!r.regions.some((x) => x.id === 'orphan'), '无有效连接的孤岛被拒');
  assert.ok(r.notes.some((n) => n.includes('孤岛') || n.includes('orphan')), '拒因有记录');
});

test('validateEmerge：实体落到起始区(未知区域)、id 规范、上限', () => {
  const { state } = stateWithRegions();
  const many = Array.from({ length: 10 }, (_, i) => ({ name: `N${i}`, kind: 'npc', regionId: 'ghost' }));
  const r = validateEmerge({ entities: many }, state);
  assert.ok(r.entities.length <= 4, '实体上限 4');
  assert.ok(r.entities.every((e) => state.regions[e.regionId]), '实体区域一定存在(未知落起始)');
});

test('applyEmerge：新区域双向连接 + NPC 带 story/记忆 + emerged 标记', () => {
  const { state } = stateWithRegions();
  const checked = validateEmerge(
    {
      regions: [{ id: 'forest', name: '迷雾林', desc: '雾气弥漫', connectsTo: ['hall'] }],
      entities: [{ name: '林中猎人', kind: 'npc', regionId: 'forest', story: '警惕的外乡人', memories: [{ category: '初见', text: '他举起弓', tags: ['弓'] }], secret: true }],
    },
    state,
  );
  const added = applyEmerge(state, checked);
  assert.ok(added.regions.includes('forest'));
  assert.ok(state.regions.forest.connectsTo.includes('hall'), '新区域连到 hall');
  assert.ok(state.regions.hall.connectsTo.includes('forest'), 'hall 反向连到 forest（双向）');
  const hunter = Object.values(state.entities).find((e) => e.name === '林中猎人');
  assert.ok(hunter && hunter.kind === 'npc');
  assert.equal(hunter.flags.emerged, true, '标记为涌现实体');
  assert.equal(hunter.flags.secret, true, '可标记秘密');
  assert.equal(hunter.story, '警惕的外乡人');
  assert.ok(state.memories[hunter.id]?.length === 1, 'NPC 记忆落地');
});

test('commitEmerge：检定失败不生成，成功才落地；无 emerge 直接返回 null', async () => {
  const room = new Room({ id: 'r_em', sequencer: new Sequencer({}), contextBudget: 3000 });
  const { member: host } = room.addMember({ sessionId: 'h', name: '房主' });
  // 无 emerge
  assert.equal(room.commitEmerge({ verdict: 'allow' }), null);
  // 检定失败
  const failed = room.commitEmerge({
    verdict: 'partial',
    check: { success: false },
    emerge: { regions: [{ id: 'vault2', name: '密室', connectsTo: ['hall'] }] },
  });
  assert.equal(failed, null, '检定失败不生成区域');
  assert.ok(!room.state.regions.vault2);
  // 检定成功
  const ok = room.commitEmerge({
    verdict: 'allow',
    check: { success: true },
    emerge: { regions: [{ id: 'vault2', name: '密室', connectsTo: ['hall'] }] },
  });
  assert.ok(ok && ok.added.regions.includes('vault2'), '检定通过生成区域');
  assert.ok(room.state.regions.vault2);
  // 涌现必须留下"看得见"的叙事痕迹，否则玩家/ GM 无法察觉世界在生长
  const emergedEvents = room.log.events.filter((e) => e.type === 'world.emerged');
  assert.equal(emergedEvents.length, 1, '涌现应产生一条 world.emerged 事件');
  assert.ok(emergedEvents[0].narration.text.includes('密室'), '事件文本应包含新地点名');
  assert.ok(emergedEvents[0].narration.text.includes('世界延展'), '应有世界延展标识');
  void host;
  room.snapshotTimer && clearInterval(room.snapshotTimer);
});

test('commitEmerge：仅涌现 NPC 与关系也会报世界延展', () => {
  const room = new Room({ id: 'r_em_npc', sequencer: new Sequencer({}), llm: null });
  const { member: host } = room.addMember({ sessionId: 'h', name: '房主' });
  const hostEntity = room.state.entities[host.entityId];
  const result = room.commitEmerge({
    verdict: 'allow',
    actorId: host.entityId,
    emerge: {
      entities: [{ name: '守塔人', kind: 'npc', regionId: 'hall', story: '世代看守灯塔' }],
      relations: [{ a: hostEntity.name, b: '守塔人', label: '受托', strength: 3 }],
    },
  });
  assert.ok(result, 'NPC 与关系涌现应被采纳');
  assert.equal(result.added.entities.length, 1);
  assert.equal(result.added.relations.length, 1, '按名字解析的关系应落地');
  const event = room.log.events.filter((e) => e.type === 'world.emerged').pop();
  assert.ok(event, 'NPC 涌现同样要留叙事痕迹');
  assert.ok(event.narration.text.includes('守塔人'), '事件应包含新登场人物名');
  room.snapshotTimer && clearInterval(room.snapshotTimer);
});

test('applyEmerge：relations 端点用【名字】解析（含本批刚涌现的 NPC），双向写入人脉图', () => {
  const { state, host } = stateWithRegions();
  const checked = validateEmerge(
    {
      entities: [
        { name: '守塔人', kind: 'npc', regionId: 'hall', story: '世代看守灯塔的哑巴老人' },
      ],
      relations: [
        { a: '主角', b: '守塔人', label: '受托', strength: 3 },
        { a: '守塔人', b: '主角', label: '受托', strength: 3 },
        { a: '主角', b: '不存在的人', label: '同谋', strength: 2 },
      ],
    },
    state,
  );
  assert.equal(checked.entities.length, 1, 'NPC 通过校验');
  assert.equal(checked.relations.length, 3, '关系通过校验（端点是名字，不做存在性预检）');

  const added = applyEmerge(state, checked);
  assert.equal(added.entities.length, 1, 'NPC 落地');
  assert.equal(added.relations.length, 2, '两条可解析的正反向关系落地，无法解析的被丢弃');
  assert.ok(added.relations.every((s) => s.includes('守塔人')), '落地记录可读');

  const npcId = added.entities[0];
  assert.ok(state.entities[npcId], 'NPC 实体存在');
  assert.equal(state.relationships[host.id].find((r) => r.targetId === npcId)?.label, '受托', '玩家侧人脉写入');
  assert.equal(state.relationships[npcId].find((r) => r.targetId === host.id)?.label, '受托', 'NPC 侧人脉写入（双向）');
  assert.equal(state.relationships[host.id].length, 1, '同一对去重，不产生重复边');
  assert.ok(!Object.values(state.entities).some((e) => e.name === '不存在的人'), '无法解析的端点不创建实体');
});

test('validateEmerge：关系端点重复/为空被拒并留痕', () => {
  const { state } = stateWithRegions();
  const r = validateEmerge(
    { relations: [
      { a: '主角', b: '主角', label: '自己', strength: 1 },
      { a: '', b: '某NPC', label: '空', strength: 1 },
    ] },
    state,
  );
  assert.equal(r.relations.length, 0, '无效端点全部被拒');
  assert.equal(r.notes.length, 2, '每条都有拒因记录');
});
