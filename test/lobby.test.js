// M8 准备大厅与角色创建：phase 状态机、世界观卡、属性模板生成、角色创建、开局硬校验、结束/重开。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';
import { assembleContext } from '../server/context.js';
import { presetById } from '../server/worldviews.js';

function makeRoom(llm = null) {
  const room = new Room({ id: 'r_lobby', sequencer: new Sequencer({}), llm });
  const { member: host } = room.addMember({ sessionId: 's_host', name: '房主' });
  const { member: player } = room.addMember({ sessionId: 's_p1', name: '爱丽丝' });
  return { room, host, player };
}

function worldCard() {
  return {
    spec: 'chara_card_v2',
    data: {
      name: '雾隐世界',
      scenario: '一个雾气弥漫的城邦。',
      system_prompt: '你是一位说书人。',
    },
  };
}

function capture(member) {
  const messages = [];
  member.send = (message) => messages.push(message);
  return messages;
}

function mockLlm(attributes, attributePoints) {
  return {
    chatJson: async () => ({ content: JSON.stringify({ attributes, attributePoints }) }),
  };
}

// 用各维度最小值构造合法属性提交（花费 0 点，必在预算内）。
function minAttrs(defs, overrides = {}) {
  const attrs = {};
  for (const def of defs) attrs[def.id] = def.min;
  return { ...attrs, ...overrides };
}

// 新流程：全员点"准备" -> maybeGenerateAttributes 异步生成属性模板（mock LLM 即时）。
async function prepareAll(room, ...members) {
  for (const m of members) room.prepare(m);
  await new Promise((resolve) => setTimeout(resolve, 20));
}

test('M8：phase 流转 lobby -> creating -> ready -> playing -> ended -> lobby（LLM 生成属性）', async () => {
  const llm = mockLlm(
    [
      { id: 'wit', label: '灵性', min: 3, max: 18, cost: 'linear' },
      { id: 'pow', label: '气力', min: 3, max: 18, cost: 'linear' },
      { id: 'mag', label: '术法', min: 3, max: 18, cost: 'linear' },
    ],
    20,
  );
  const { room, host, player } = makeRoom(llm);
  assert.equal(room.state.phase, 'lobby');

  // 非房主不能设世界观
  const denied = capture(player);
  await room.setWorldview(player, worldCard());
  assert.ok(denied.some((m) => m.type === 'action.rejected' && m.code === 'host_only'));

  // 房主设世界观 -> worldbook 阶段（等待全员准备）
  const hostMsgs = capture(host);
  assert.equal(await room.setWorldview(host, worldCard()), true);
  assert.equal(room.state.phase, 'worldbook');
  assert.ok(room.state.worldview);
  assert.equal(room.state.worldview.attributes, null, '属性未就位，等全员准备');
  assert.ok(hostMsgs.some((m) => m.type === 'worldview.updated'));
  assert.ok(hostMsgs.some((m) => m.type === 'worldbook.ready'));

  // 全员准备 -> creating + AI 依世界书生成属性
  await prepareAll(room, host, player);
  assert.equal(room.state.phase, 'creating');
  assert.equal(room.state.worldview.attributes.length, 3);
  assert.equal(room.state.worldview.attributePoints, 20);
  assert.ok(hostMsgs.some((m) => m.type === 'worldview.attributes.generating'));
  assert.ok(hostMsgs.some((m) => m.type === 'worldview.attributes.ready' && m.source === 'llm'));

  const defs = room.state.worldview.attributes;
  // 玩家创建角色（合法）-> 房主尚未创建，仍处于 creating
  const pMsgs = capture(player);
  room.createRole(player, { personality: '谨慎', appearance: '黑袍', attributes: minAttrs(defs, { wit: 14, pow: 12 }) });
  assert.equal(player.created, true);
  assert.ok(pMsgs.some((m) => m.type === 'role.updated' && m.ok));
  assert.equal(room.state.phase, 'creating');

  // 房主也创建 -> 全员 created -> ready
  room.createRole(host, { personality: '沉稳', appearance: '', attributes: minAttrs(defs, { wit: 12, pow: 12 }) });
  assert.equal(room.state.phase, 'ready');

  // 超预算拒绝
  const p2 = capture(player);
  room.createRole(player, { personality: '谨慎', appearance: '', attributes: minAttrs(defs, { wit: 18, pow: 18, mag: 18 }) });
  assert.ok(p2.some((m) => m.type === 'action.rejected' && m.code === 'bad_attributes'));

  // 房主开局
  const startMsgs = capture(host);
  assert.equal(room.tryStart(host), true);
  assert.equal(room.state.phase, 'playing');
  assert.ok(startMsgs.some((m) => m.type === 'game.started'));

  // 结束 -> ended
  room.endGame(host, '通关');
  assert.equal(room.state.phase, 'ended');

  // 重开 -> lobby，清空 created/ready
  room.restartGame(host);
  assert.equal(room.state.phase, 'lobby');
  assert.equal(player.created, false);
});

test('M8：无 LLM（纯规则降级）回退固定默认模板', async () => {
  const { room, host, player } = makeRoom();
  const hostMsgs = capture(host);
  await room.setWorldview(host, worldCard());
  assert.equal(room.state.phase, 'worldbook');
  await prepareAll(room, host, player);
  assert.equal(room.state.worldview.attributes.length, 4);
  assert.equal(room.state.worldview.attributePoints, 27);
  assert.ok(hostMsgs.some((m) => m.type === 'worldview.attributes.ready' && m.source === 'default'));

  const defs = room.state.worldview.attributes;
  room.createRole(player, { personality: '果断', attributes: minAttrs(defs) });
  assert.equal(player.created, true);
});

test('M8：属性模板生成中，创建角色与开局被拒绝', async () => {
  // 挂起的 LLM 调用，模拟生成中；测试结束后手动 resolve 以释放。
  let resolveChat;
  const { room, host, player } = makeRoom({
    chatJson: () =>
      new Promise((resolve) => {
        resolveChat = resolve;
      }),
  });
  await room.setWorldview(host, worldCard());
  // worldbook 阶段：createRole 被拒 phase_locked（属性尚未开始）
  const deny0 = capture(player);
  room.createRole(player, { personality: 'x', attributes: {} });
  assert.ok(deny0.some((m) => m.type === 'action.rejected' && m.code === 'phase_locked'));

  // 全员准备 -> creating（属性生成挂起）
  room.prepare(host);
  room.prepare(player);
  await new Promise((resolve) => setTimeout(resolve, 10));

  const deny = capture(player);
  room.createRole(player, { personality: 'x', attributes: {} });
  assert.ok(deny.some((m) => m.type === 'action.rejected' && m.code === 'attributes_not_ready'));

  const startDeny = capture(host);
  room.tryStart(host);
  assert.ok(startDeny.some((m) => m.type === 'action.rejected' && m.code === 'attributes_not_ready'));

  resolveChat({ content: JSON.stringify({ attributes: [{ id: 'a', label: '甲', min: 1, max: 10 }, { id: 'b', label: '乙', min: 1, max: 10 }, { id: 'c', label: '丙', min: 1, max: 10 }], attributePoints: 27 }) });
  await new Promise((resolve) => setTimeout(resolve, 20)); // 释放挂起，让测试干净结束
});

test('M8：开局硬校验拒绝缺世界观/未创建角色', async () => {
  const { room, host, player } = makeRoom();

  // 缺世界观
  const noWorld = capture(host);
  room.tryStart(host);
  assert.ok(noWorld.some((m) => m.type === 'action.rejected' && m.code === 'no_worldview'));

  // 有世界观（默认模板）但玩家未创建
  await room.setWorldview(host, worldCard());
  await prepareAll(room, host, player);
  const notCreated = capture(host);
  room.tryStart(host);
  assert.ok(notCreated.some((m) => m.type === 'action.rejected' && m.code === 'not_created'));

  // 全员创建后开局成功
  const defs = room.state.worldview.attributes;
  room.createRole(player, { personality: '果断', attributes: minAttrs(defs) });
  room.createRole(host, { personality: '沉稳', attributes: minAttrs(defs) });
  assert.equal(room.state.phase, 'ready');
  assert.equal(room.tryStart(host), true);
  assert.equal(room.state.phase, 'playing');
});

test('M8：世界观的上下文注入与属性展示', async () => {
  const { room, host, player } = makeRoom();
  await room.setWorldview(host, worldCard());
  await prepareAll(room, host, player);
  const defs = room.state.worldview.attributes;
  room.createRole(player, { personality: '谨慎', appearance: '', attributes: minAttrs(defs) });

  const context = assembleContext({
    state: room.state,
    viewer: { entityId: player.entityId, role: 'player' },
    events: [],
    actions: [],
    worldview: room.state.worldview,
  });
  assert.ok(context.text.includes('【世界观】'));
  assert.ok(context.text.includes('雾隐世界'));
  assert.ok(context.text.includes('购点预算'));
});

test('M8-5：非 playing 拒绝动作/移动，playing 后允许提交', async () => {
  const { room, host, player } = makeRoom();

  // lobby 阶段：动作与移动均被拒
  const denyAction = capture(player);
  room.submitAction(player, { actionId: 'ac_1', actorId: player.entityId, kind: 'speak', intent: 'hi', targets: [] });
  assert.ok(denyAction.some((m) => m.type === 'action.rejected' && m.code === 'phase_locked'));

  const denyMove = capture(player);
  room.move(player, 'cellar');
  assert.ok(denyMove.some((m) => m.type === 'action.rejected' && m.code === 'phase_locked'));

  // 进入 playing
  await room.setWorldview(host, worldCard());
  await prepareAll(room, host, player);
  const defs = room.state.worldview.attributes;
  room.createRole(player, { personality: '果断', attributes: minAttrs(defs) });
  room.createRole(host, { personality: '沉稳', attributes: minAttrs(defs) });
  assert.equal(room.tryStart(host), true);
  assert.equal(room.state.phase, 'playing');

  // playing 阶段：动作可提交
  const ok = capture(player);
  room.submitAction(player, { actionId: 'ac_2', actorId: player.entityId, kind: 'speak', intent: '你好，酒保', targets: [] });
  assert.ok(ok.some((m) => m.type === 'action.accepted'));
});

test('M8：世界书生成失败必须广播 worldbook.failed（否则前端按钮永久禁用，看起来像卡死）', async () => {
  const llm = {
    role: () => ({
      enabled: true,
      chatJson: async () => { throw new Error('model-timeout'); },
    }),
  };
  const { room, host } = makeRoom(llm);
  const msgs = capture(host);
  await room.generateWorldbookFromText(host, '一个常年下雨的海边小城');
  assert.ok(msgs.some((m) => m.type === 'worldbook.generating'), '应先广播开始生成');
  const failed = msgs.filter((m) => m.type === 'worldbook.failed');
  assert.equal(failed.length, 1, '失败必须广播');
  assert.ok(failed[0].detail.includes('model-timeout'), '应保留原始报错供排查');
  assert.ok(failed[0].error.includes('超时'), '诊断文案应可读');
  assert.ok(msgs.some((m) => m.type === 'action.rejected' && m.code === 'worldbook_gen_failed'));
  assert.equal(room.state.phase, 'lobby', '失败后阶段应可重试，不被锁死');
});

test('M8：模型下线/无权限时给出可直接照做的诊断文案', async () => {
  const cases = [
    ['llm-http-400: {"error":{"message":"模型不可用：egg-alpha-003","code":"MODEL_NOT_AVAILABLE"}}', '下线'],
    ['llm-http-403: {"error":{"message":"模型 egg-alpha-004 调用失败","code":"MODEL_CALL_FAILED"}}', '权限'],
  ];
  for (const [raw, keyword] of cases) {
    const llm = { role: () => ({ enabled: true, chatJson: async () => { throw new Error(raw); } }) };
    const { room, host } = makeRoom(llm);
    const msgs = capture(host);
    await room.generateWorldbookFromText(host, '一个小城');
    const failed = msgs.filter((m) => m.type === 'worldbook.failed');
    assert.equal(failed.length, 1, `${keyword}：应广播失败`);
    assert.ok(failed[0].error.includes(keyword), `${keyword}：诊断应点出根因，实际=${failed[0].error}`);
    assert.ok(!failed[0].error.includes('MODEL_'), '诊断不应直接抛原始错误码');
  }
});

test('M8：模型未配置时世界书生成给出明确原因', async () => {
  const { room, host } = makeRoom(null);
  const msgs = capture(host);
  await room.generateWorldbookFromText(host, '一个常年下雨的海边小城');
  assert.ok(msgs.some((m) => m.type === 'action.rejected' && m.code === 'llm_not_configured'));
  assert.equal(room.state.phase, 'lobby');
});
