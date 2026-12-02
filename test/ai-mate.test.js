// AI 队友人格系统：人格、上下文、提示词、行动生成、降级、房间集成。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';
import {
  AI_PERSONALITIES,
  AI_CHARACTER_IDS,
  personalityById,
  aiPersonalityList,
  buildAIMateContext,
  buildAIMatePrompt,
  generateAIAction,
} from '../server/ai-mate.js';

test('人格预设：通用性格 4 种 + 致敬角色层，personalityById 默认激进', () => {
  const traits = AI_PERSONALITIES.filter((p) => p.kind === 'trait');
  assert.equal(traits.length, 4);
  for (const id of ['aggressive', 'peaceful', 'cautious', 'curious']) {
    assert.ok(AI_PERSONALITIES.find((p) => p.id === id), `缺少人格 ${id}`);
  }
  // 致敬角色（桐人/亚丝娜等）
  for (const id of ['kirito', 'asuna']) {
    const p = personalityById(id);
    assert.ok(p && p.kind === 'hero', `缺少角色 ${id}`);
    assert.ok(p.name && p.title, '角色有名号');
    assert.ok(p.style && p.manner && Array.isArray(p.lines), '角色有说话风格/行为倾向/台词');
    assert.ok(Array.isArray(p.attrKeys), '角色有属性偏好');
  }
  assert.equal(personalityById('peaceful').name, '平和');
  assert.equal(personalityById('nope').id, 'aggressive'); // 未知回退激进
  assert.ok(AI_CHARACTER_IDS.includes('kirito'));
  const list = aiPersonalityList();
  assert.ok(list.some((x) => x.id === 'kirito' && x.kind === 'hero'));
});

test('buildAIMatePrompt：致敬角色注入说话风格/台词/身份', () => {
  const p = personalityById('levi');
  const ctx = buildAIMateContext({
    room: { state: { entities: { e1: { name: '利威尔', regionId: 'hall', attrs: { str: 15 } } }, worldview: { name: 'W', scenario: 'S' }, entities2: {} }, members: new Map() },
    mate: { entityId: 'e1' },
    personality: p,
  });
  const msgs = buildAIMatePrompt(ctx);
  const sys = msgs[0].content;
  assert.ok(sys.includes('利威尔') && sys.includes('兵长'), '名号注入');
  assert.ok(sys.includes(p.style), '说话风格注入');
  assert.ok(sys.includes(p.manner), '行为倾向注入');
  assert.ok(msgs[1].role === 'user', 'json_object 需 user 消息');
});

test('buildAIMateContext 含规则/人格/场景/自身', () => {
  const room = new Room({ id: 'r_ctx' });
  const host = room.addMember({ sessionId: 's_h', name: '房主' }).member;
  const res = room.addAIMate(host, 'cautious');
  assert.equal(res.ok, true);
  const ctx = buildAIMateContext({ room, mate: room.aiMates[0], personality: personalityById('cautious') });
  assert.match(ctx.name, /AI·谨慎/);
  assert.equal(ctx.personality, '谨慎');
  assert.match(ctx.rules, /每轮提交一个行动/);
  assert.match(ctx.personalityHint, /谨慎/);
  assert.ok(ctx.worldview.length >= 0);
});

test('提示词：激进与平和人格不同', () => {
  const aggressive = buildAIMatePrompt({ name: 'A', personality: '激进', rules: 'r', worldview: 'w', scene: '', region: 'hall', visible: '', attrs: '', personalityHint: '激进提示', nearby: '' });
  const peaceful = buildAIMatePrompt({ name: 'A', personality: '平和', rules: 'r', worldview: 'w', scene: '', region: 'hall', visible: '', attrs: '', personalityHint: '平和提示', nearby: '' });
  assert.notEqual(aggressive[0].content, peaceful[0].content);
  assert.match(aggressive[0].content, /激进提示/);
  assert.match(peaceful[0].content, /平和提示/);
});

test('generateAIAction 解析 LLM 返回的 JSON 行动', async () => {
  const llm = { chatJson: async () => ({ content: '{"kind":"attack","targets":[{"entityId":"e1"}],"intent":"出击"}' }) };
  const action = await generateAIAction({ llm, ctx: { nearby: '' } });
  assert.equal(action.kind, 'attack');
  assert.equal(action.targets[0].entityId, 'e1');
  assert.equal(action.intent, '出击');
});

test('generateAIAction 失败降级默认观察（不断档）', async () => {
  const llm = { chatJson: async () => { throw new Error('boom'); } };
  const action = await generateAIAction({ llm, ctx: {} });
  assert.equal(action.kind, 'observe');
  assert.equal(action.intent, '观察四周');
});

test('generateAIAction 非 JSON 响应也降级默认', async () => {
  const llm = { chatJson: async () => ({ content: '不是JSON' }) };
  const action = await generateAIAction({ llm, ctx: {} });
  assert.equal(action.kind, 'observe');
});

test('addAIMate：非 host 拒绝；host 添加成功；重复同人格拒绝；不同人格可并存', () => {
  const room = new Room({ id: 'r_ai', sequencer: new Sequencer({}) });
  const host = room.addMember({ sessionId: 's_h', name: '房主' }).member;
  const player = room.addMember({ sessionId: 's_p', name: '路人' }).member;

  const denied = room.addAIMate(player, 'aggressive');
  assert.equal(denied.error, 'host_only');

  const ok = room.addAIMate(host, 'peaceful');
  assert.equal(ok.ok, true);
  assert.equal(room.aiMates.length, 1);
  assert.ok(room.members.has(room.aiMates[0].memberId));
  assert.ok(room.state.turn.order.includes(room.aiMates[0].entityId));

  // 不同人格：允许
  const ok2 = room.addAIMate(host, 'curious');
  assert.equal(ok2.ok, true);
  assert.equal(room.aiMates.length, 2);

  // 重复同人格：拒绝
  const again = room.addAIMate(host, 'curious');
  assert.equal(again.error, 'ai_mate_exists');
});

test('addAIMate 在 ready 阶段也可添加；onlinePlayers 排除 AI（不阻塞开局）', () => {
  const room = new Room({ id: 'r_rdy', sequencer: new Sequencer({}) });
  const host = room.addMember({ sessionId: 's_h', name: '房主' }).member;
  room.state.phase = 'ready'; // 玩家建角色后
  const ok = room.addAIMate(host, 'aggressive');
  assert.equal(ok.ok, true);
  assert.equal(room.onlinePlayers().length, 1, 'onlinePlayers 只含真人');
  assert.equal(room.onlinePlayers()[0].id, host.id);
  assert.equal(room.onlineMembers().length, 2, 'onlineMembers 含 AI');
});

test('maybeAIAct：玩家行动结算后每个 AI 依次跟一次（submitAction 被调用）', async () => {
  const submitted = [];
  const sequencer = { submit: (roomId, action) => { submitted.push(action.actorId); return submitted.length; }, queueSize: () => 0 };
  const llm = {
    role: () => ({ chatJson: async () => ({ content: '{"kind":"observe","targets":[],"intent":"看看情况"}' }) }),
  };
  const room = new Room({ id: 'r_mai', sequencer, llm });
  const host = room.addMember({ sessionId: 's_h', name: '房主' }).member;
  room.addAIMate(host, 'curious');
  room.addAIMate(host, 'aggressive');
  room.state.phase = 'playing';
  const aiIds = room.aiMates.map((m) => m.entityId);

  await room.maybeAIAct([{ actorId: host.entityId }]);
  assert.equal(submitted.length, 2, '两个 AI 各提交一次');
  assert.deepEqual(submitted, aiIds, 'AI 按添加顺序跟随');

  // 纯 AI 行动（无玩家）不触发
  submitted.length = 0;
  await room.maybeAIAct(aiIds.map((id) => ({ actorId: id })));
  assert.equal(submitted.length, 0, '纯 AI 行动不应再触发跟随');
});
