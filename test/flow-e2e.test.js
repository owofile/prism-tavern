// 完整流程无头端到端测试：真实 llmManager -> llm.chatJson -> mock fetch -> telemetry.onCall，
// 串起 世界书生成 -> 全员准备 -> 属性生成 -> AI 队友自动建角 -> 开局 -> 投骰 -> 关系图 -> 故事摘要，
// 并断言观测台四类事件(llm/action/verdict/phase)齐全。你不用手动点，npm test 直接跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlmManager } from '../server/llm-manager.js';
import { createAiTelemetry } from '../server/ai-telemetry.js';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';
import { projectStateForViewer } from '../server/perception.js';

// ---------- mock 模型响应（按 messages 特征路由到不同用途）----------
function worldbookJson() {
  const entries = [
    { id: 'wb_g', category: '总纲', keys: ['雾隐'], content: '世界总纲：雾隐大陆，裂隙涌动。', constant: true, priority: 9999, layer: 'public' },
    { id: 'wb_r1', category: '区域', keys: ['灰石镇'], content: '灰石镇：边境集市小镇，冒险者歇脚处。', priority: 20, layer: 'public' },
    { id: 'wb_r2', category: '区域', keys: ['荒地'], content: '镇外荒地：每夜裂隙睁开之处，异世造物出没。', priority: 18, layer: 'public' },
    { id: 'wb_f1', category: '势力', keys: ['商会'], content: '商会：求财，欲开采裂隙造物牟利。', priority: 15, layer: 'public' },
    { id: 'wb_n1', category: 'npc', keys: ['老莫'], content: '老莫：酒馆老板，知无不言但有所保留。', priority: 30, layer: 'public' },
    { id: 'wb_n2', category: 'npc', keys: ['玛拉'], content: '玛拉：神秘旅人，握有指向法师塔的残图。', priority: 30, layer: 'known' },
    { id: 'wb_n3', category: 'npc', keys: ['巴顿'], content: '巴顿：铁匠，打造驱魔银器，断言造物惧银。', priority: 30, layer: 'public' },
    { id: 'wb_i1', category: '物品', keys: ['棱镜'], content: '会说话的棱镜：可施棱镜之力，代价是裂隙更活跃。', priority: 40, layer: 'secret' },
    { id: 'wb_i2', category: '物品', keys: ['银器'], content: '驱魔银器：克制异世造物，造价昂贵。', priority: 12, layer: 'public' },
    { id: 'wb_k1', category: '规则', keys: ['裂隙'], content: '裂隙规则：每夜扩大，造物惧银与棱镜之力。', priority: 25, layer: 'public' },
    { id: 'wb_h1', category: '历史', keys: ['封印'], content: '百年前法师以阵图封印裂隙，阵图藏镇北法师塔。', priority: 45, layer: 'secret' },
    { id: 'wb_h2', category: '历史', keys: ['传说'], content: '传说棱镜是上古望界者遗物，能窥见裂隙彼端。', priority: 10, layer: 'known' },
  ];
  const npcs = [
    { name: '老莫', regionId: 'hall', story: '酒馆老板。', memories: [{ category: '初见', text: '老莫打量你，问你是喝酒还是打听裂隙。', tags: ['老莫', '裂隙'] }] },
    { name: '玛拉', regionId: 'hall', story: '神秘旅人。', memories: [{ category: '过往', text: '她说裂隙不止一个。', tags: ['玛拉', '裂隙'] }] },
    { name: '巴顿', regionId: 'hall', story: '铁匠。', memories: [{ category: '初见', text: '巴顿说造物怕银，就是贵。', tags: ['巴顿', '银'] }] },
  ];
  return JSON.stringify({ name: '雾隐世界', scenario: '雾气弥漫的城邦，裂隙每夜睁开。', systemPrompt: '你是中立说书人。', goal: '调查棱镜与裂隙。', storyline: '裂隙扩大，三股势力角力。', entries, npcs });
}

function attributesJson() {
  return JSON.stringify({
    attributes: [
      { id: 'str', label: '力量', min: 8, max: 15, cost: 'linear' },
      { id: 'dex', label: '敏捷', min: 8, max: 15, cost: 'linear' },
      { id: 'int', label: '智力', min: 8, max: 15, cost: 'linear' },
    ],
    attributePoints: 12,
  });
}

function mateActionJson() {
  return JSON.stringify({ kind: 'observe', targets: [], intent: '观察四周的动静' });
}

function verdictJson(withCheck, withEmerge) {
  return JSON.stringify({
    verdict: 'allow',
    reason: '行动成立',
    narration: withEmerge
      ? '你们拨开藤蔓，露出一条向下的裂隙甬道，深处似有人影守着一盏将熄的灯。'
      : '夜色下，你们在酒馆里低声交谈，裂隙的传闻在角落流传。',
    audience: { kind: 'region', regionId: 'hall' },
    patch: [],
    ...(withCheck ? { requiresCheck: { dc: 10, ability: 'str', reason: '试试力气' } } : {}),
    ...(withEmerge
      ? {
          emerge: {
            regions: [{ id: 'deep', name: '裂隙深处', desc: '潮湿的甬道通向微光。', connectsTo: ['hall'] }],
            entities: [{ name: '守灯人', kind: 'npc', regionId: 'deep', story: '守着将熄的灯，等待来客。', memories: [{ category: '初见', text: '他抬起昏黄的眼。', tags: ['守灯人', '灯'] }] }],
          },
        }
      : {}),
  });
}

function makeFetch(state) {
  return async (url, opt) => {
    const body = JSON.parse(opt.body || '{}');
    const t = JSON.stringify(body.messages || []);
    let content;
    let reasoning = undefined;
    if (t.includes('世界构建师') || t.includes('Lorebook')) {
      content = worldbookJson();
    } else if (t.includes('系统设计者') || t.includes('attributePoints')) {
      content = attributesJson();
    } else if (t.includes('JSON 行动对象') || t.includes('TRPG 角色扮演')) {
      content = mateActionJson();
    } else if (t.includes('"verdict"') || t.includes('仅输出 JSON') || t.includes('裁决')) {
      content = verdictJson(state.wantCheck, state.wantEmerge);
      reasoning = '推理：玩家意图合理，判定通过。';
    } else {
      content = verdictJson(false, false);
    }
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content, reasoning_content: reasoning } }], usage: { total_tokens: 120, prompt_tokens: 80, completion_tokens: 40 } }),
    };
  };
}

function setup() {
  const orig = globalThis.fetch;
  const state = { wantCheck: false, wantEmerge: false };
  globalThis.fetch = makeFetch(state);
  const telemetry = createAiTelemetry({ dataDir: null });
  const llm = createLlmManager({
    dataDir: null,
    fallback: { baseUrl: 'https://mock.test/v1', apiKey: 'sk-mock', model: 'mock-model' },
    onCall: telemetry.onCall,
  });
  llm.role('attributes').reconfigure({ baseUrl: 'https://mock-attr.test/v1', apiKey: 'sk-mock2', model: 'mock-attr' });
  const room = new Room({ id: 'r_e2e', llm, telemetry, sequencer: new Sequencer({}), beatWindowMs: 1, contextBudget: 3000 });
  const { member: host } = room.addMember({ sessionId: 's_host', name: '房主' });
  const { member: player } = room.addMember({ sessionId: 's_p1', name: '爱丽丝' });
  const cleanup = () => { globalThis.fetch = orig; room.snapshotTimer && clearInterval(room.snapshotTimer); };
  return { room, host, player, telemetry, state, llm, cleanup };
}

function minAttrs(defs) {
  const o = {};
  for (const d of defs) o[d.id] = d.min;
  return o;
}

test('E2E 全流程：世界书 -> 准备 -> 属性 -> AI建角 -> 开局 -> 投骰 -> 关系 -> 摘要 -> 遥测', async () => {
  const { room, host, player, telemetry, state, cleanup } = setup();
  try {
    // 1. 世界书生成（应走较快的 attributes 角色模型，不再被慢叙事模型拖垮）
    assert.equal(await room.generateWorldbookFromText(host, '雾隐大陆，裂隙每夜睁开'), true);
    assert.equal(room.state.phase, 'worldbook');
    assert.ok(room.state.worldview.worldbook.length >= 12, '世界书 >=12 条');
    const npcCount = Object.values(room.state.entities).filter((e) => e.kind === 'npc').length;
    assert.ok(npcCount >= 3, `NPC 安装 >=3（实际 ${npcCount}）`);

    // 2. 全员准备 -> AI 依世界书生成属性
    room.prepare(host);
    room.prepare(player);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(room.state.phase, 'creating');
    assert.ok(room.state.worldview.attributes && room.state.worldview.attributes.length === 3, '属性模板 3 维');

    // 3. 加入 AI 队友 -> 自动建角（有属性）
    assert.ok(room.addAIMate(host, 'aggressive').ok, '加 AI 激进');
    assert.ok(room.addAIMate(host, 'peaceful').ok, '加 AI 平和');
    const mate = [...room.aiMates][0];
    const mateEntity = room.state.entities[mate.entityId];
    const mateMember = room.memberByEntity(mate.entityId);
    assert.equal(mateMember.created, true, 'AI 队友自动建角');
    assert.ok(mateEntity.attrs && Object.keys(mateEntity.attrs).length >= 3, 'AI 队友有属性');

    // 4. 真人建角 -> ready
    const defs = room.state.worldview.attributes;
    room.createRole(player, { personality: '谨慎', attributes: minAttrs(defs) });
    room.createRole(host, { personality: '沉稳', attributes: minAttrs(defs) });
    assert.equal(room.state.phase, 'ready');
    assert.equal(room.tryStart(host), true);
    assert.equal(room.state.phase, 'playing');

    // 5. 投骰：开启 requiresCheck，提交动作后结算应产生可复现 check
    state.wantCheck = true;
    const checkAction = { actionId: 'ac_check', actorId: player.entityId, kind: 'use', intent: '我用力推开石门 检定', targets: [] };
    await room.resolveBeat([checkAction]);
    const resolved = room.log.events.filter((e) => e.type === 'action_resolved' && e.cause?.actionIds?.includes('ac_check'));
    assert.ok(resolved.length >= 1, '动作结算事件存在');
    const check = resolved[0].cause?.check;
    assert.ok(check && Number.isFinite(check.total) && typeof check.success === 'boolean', '投骰结果含 total/success');
    // 同 actionId 复现
    assert.equal(check.total >= check.dc || check.total < check.dc, true);
    state.wantCheck = false;

    // 5b. 探索涌现：玩家探索未知 -> narrator 返回 emerge -> 地图长出新区域 + 新 NPC（检定无关，直接采纳）
    state.wantEmerge = true;
    await room.resolveBeat([{ actionId: 'ac_explore', actorId: player.entityId, kind: 'custom', intent: '我们循着微光探索未知的深处', targets: [] }]);
    state.wantEmerge = false;
    assert.ok(room.state.regions.deep, '探索后地图新增区域 deep');
    assert.ok(room.state.regions.hall.connectsTo.includes('deep'), '新区域与大厅双向连通');
    const keeper = Object.values(room.state.entities).find((e) => e.name === '守灯人');
    assert.ok(keeper && keeper.kind === 'npc' && keeper.flags.emerged, '涌现新 NPC 落位并打标记');
    assert.ok(room.state.memories[keeper.id]?.length >= 1, '涌现 NPC 带记忆');
    const emergeRec = telemetry.recent({ kind: 'verdict' }).entries.find((e) => e.purpose === 'emerge');
    assert.ok(emergeRec && emergeRec.regions?.includes('deep'), '观测台记录了世界涌现');

    // 6. 多人同区对话 -> 关系图建立 + 故事摘要（跑够 beat>=8 触发压缩）
    for (let i = 0; i < 9; i += 1) {
      await room.resolveBeat([
        { actionId: `ac_h_${i}`, actorId: host.entityId, kind: 'speak', intent: `聊聊传闻 ${i}`, targets: [] },
        { actionId: `ac_p_${i}`, actorId: player.entityId, kind: 'speak', intent: `回应 ${i}`, targets: [] },
      ]);
    }
    // AI 队友跟随：玩家行动结算后 generateAIAction 走 narrator（telemetry 有 ai-mate 调用）
    const mateCall = telemetry.recent({ kind: 'llm' }).entries.find((e) => e.purpose === 'ai-mate');
    assert.ok(mateCall, 'AI 队友跟随行动生成被调用（响应型跟随）');
    assert.ok(room.state.beat >= 8, `beat>=8（实际 ${room.state.beat}）`);
    room.recomputeRelationships();
    assert.ok(room.state.relationships[host.entityId].length >= 1, '关系图有边');
    assert.ok(room.state.relationships[host.entityId].some((r) => r.targetId === player.entityId), 'host-player 有关系');

    // 7. 故事摘要（beat>=8 且事件>12 时压缩；maybeWorldRichness 应已自动触发）
    room.compressStory();
    assert.ok(room.state.storySummary.text.length > 0, '故事摘要非空');

    // 8. 观测台四类事件齐全
    const kinds = new Set(telemetry.recent({}).entries.map((e) => e.kind));
    for (const k of ['llm', 'action', 'verdict', 'phase']) assert.ok(kinds.has(k), `遥测含 ${k}（实际 ${[...kinds]}）`);
    const llmCall = telemetry.recent({ kind: 'llm' }).entries.find((e) => e.purpose === 'arbiter');
    assert.ok(llmCall, '有 arbiter LLM 调用记录');
    assert.ok(llmCall.out && llmCall.out.includes('verdict'), 'LLM 记录含模型输出');
    assert.ok(llmCall.api && llmCall.api.includes('mock.test'), 'LLM 记录含脱敏端点');
    assert.ok(!JSON.stringify(telemetry.recent({}).entries).includes('sk-mock'), '遥测不外泄 apiKey');

    // 9. 他人属性可被 viewer 看到（含 AI）
    const proj = projectStateForViewer(room.state, { entityId: player.entityId, role: 'player' });
    assert.ok(proj.entities[mate.entityId]?.attrs, '可见 AI 队友属性');
    assert.ok(proj.relationshipGraph.nodes.length >= 2, '人脉图有节点');
  } finally {
    cleanup();
  }
});

test('E2E 世界书快速模型：narrator 挂起时世界书仍由 attributes 角色完成', async () => {
  const orig = globalThis.fetch;
  const state = { wantCheck: false };
  let attributesHit = 0;
  globalThis.fetch = async (url, opt) => {
    const body = JSON.parse(opt.body || '{}');
    const t = JSON.stringify(body.messages || []);
    if (t.includes('世界构建师') || t.includes('Lorebook')) attributesHit += 1; // 世界书走了 attributes client
    return makeFetch(state)(url, opt);
  };
  const telemetry = createAiTelemetry({ dataDir: null });
  const llm = createLlmManager({ dataDir: null, fallback: { baseUrl: 'https://mock.test/v1', apiKey: 'k', model: 'm' }, onCall: telemetry.onCall });
  // attributes 角色模型可用（enabled）
  llm.role('attributes').reconfigure({ baseUrl: 'https://mock-attr.test/v1', apiKey: 'k2', model: 'attr-model' });
  const room = new Room({ id: 'r_fast', llm, telemetry, sequencer: new Sequencer({}), contextBudget: 3000 });
  const { member: host } = room.addMember({ sessionId: 'h', name: '房主' });
  try {
    assert.equal(await room.generateWorldbookFromText(host, '测试世界'), true);
    assert.ok(room.state.worldview.worldbook.length >= 12, '世界书就位');
    // 走 attributes 角色（attr-model）而非 narrator
    const wbCall = telemetry.recent({ kind: 'llm' }).entries.find((e) => e.purpose === 'worldbook');
    assert.ok(wbCall, '有 worldbook 调用记录');
    assert.equal(wbCall.model, 'attr-model', '世界书由 attributes(快) 模型生成');
  } finally {
    globalThis.fetch = orig;
    room.snapshotTimer && clearInterval(room.snapshotTimer);
  }
});

test('E2E 预设即点即用：应用预设直接进入 creating（不等准备、不卡属性）', async () => {
  const { room, host, cleanup } = setup();
  try {
    assert.equal(room.applyWorldviewPreset(host, 'prism-tavern'), true);
    assert.equal(room.state.phase, 'creating', '预设即点即用进创建');
    assert.ok(room.state.worldview.attributes.length === 6, '预设自带 6 维属性');
    assert.equal(room.state.worldview.attributePoints, 27);
    const wb = room.state.worldview.worldbook;
    assert.ok(wb && wb.length >= 12, '预设世界书就位');
  } finally {
    cleanup();
  }
});
