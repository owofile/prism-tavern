// 信息面板数据：recomputeRelationships 未同场不建边；projectStateForViewer 下发 relationshipGraph(去重)/storySummary/relationships。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { createEntity, createRoomState } from '../server/state.js';
import { projectStateForViewer } from '../server/perception.js';

test('recomputeRelationships：共同出场才有边，未同场不相连', () => {
  const room = new Room({ id: 'r_rel', beatWindowMs: 1200 });
  const a = createEntity(room.state, { name: 'A', kind: 'player', regionId: 'hall' });
  const b = createEntity(room.state, { name: 'B', kind: 'player', regionId: 'hall' });
  const c = createEntity(room.state, { name: 'C', kind: 'player', regionId: 'hall' });
  room.log.events = [{ seq: 1, actors: [a.id, b.id] }];
  room.recomputeRelationships();
  const rel = room.state.relationships;
  assert.ok(rel[a.id].some((r) => r.targetId === b.id), 'A-B 同场 → 有边');
  assert.ok(!rel[a.id].some((r) => r.targetId === c.id), 'A-C 未同场 → 无边');
  if (room.snapshotTimer) clearInterval(room.snapshotTimer);
});

test('projectStateForViewer 输出 relationshipGraph（去重）+ storySummary + relationships', () => {
  const state = createRoomState('r_g');
  const a = createEntity(state, { name: 'A', kind: 'player' });
  const b = createEntity(state, { name: 'B', kind: 'player' });
  state.relationships = {
    [a.id]: [{ targetId: b.id, label: '相识', strength: 1 }],
    [b.id]: [{ targetId: a.id, label: '相识', strength: 1 }],
  };
  state.storySummary = { text: '从前有座酒馆' };
  const proj = projectStateForViewer(state, { entityId: a.id, role: 'player' });
  assert.equal(proj.relationshipGraph.edges.length, 1, 'a-b 双向去重为一条边');
  assert.equal(proj.relationshipGraph.edges[0].label, '相识');
  assert.ok(proj.relationshipGraph.nodes.includes(a.id) && proj.relationshipGraph.nodes.includes(b.id));
  assert.equal(proj.storySummary.text, '从前有座酒馆');
  assert.ok(Array.isArray(proj.relationships), '保留 viewer 视角关系列表');
});

test('projectStateForViewer：秘密实体不入人脉图节点', () => {
  const state = createRoomState('r_secret');
  const a = createEntity(state, { name: 'A', kind: 'player' });
  const s = createEntity(state, { name: '潜伏者', kind: 'npc' });
  state.entities[s.id].flags = { secret: true };
  state.relationships = { [a.id]: [{ targetId: s.id, label: '相识', strength: 1 }], [s.id]: [] };
  const proj = projectStateForViewer(state, { entityId: a.id, role: 'player' });
  assert.ok(!proj.relationshipGraph.nodes.includes(s.id), '未知秘密实体不作为节点');
  assert.equal(proj.relationshipGraph.edges.length, 0, '一端不可见则不成边');
});
