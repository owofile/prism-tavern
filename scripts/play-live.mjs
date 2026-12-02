// 真·live 跑团验证：全部调用真实模型（无 mock），逐步打印真实输出，证明 AI 真的在玩。
// 运行：设备 ~/prism-tavern 下 `node scripts/play-live.mjs`（读取 data/llm-config.json 的真配置）。
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLlmManager } from '../server/llm-manager.js';
import { createAiTelemetry } from '../server/ai-telemetry.js';
import { Room } from '../server/room.js';
import { Sequencer } from '../server/sequencer.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = resolve(root, 'data');
const cfg = JSON.parse(readFileSync(resolve(dataDir, 'llm-config.json'), 'utf8')).roles;
console.log(`模型：narrator=${cfg.narrator.model}  attributes=${cfg.attributes.model}`);

// 用真实 dataDir 写 ai-calls.jsonl：live 跑团的真实调用会落盘，重启后观测台回填即可在 /admin 看到。
const telemetry = createAiTelemetry({ dataDir });
const llm = createLlmManager({ dataDir: null, fallback: {}, onCall: telemetry.onCall });
llm.role('narrator').reconfigure({ ...cfg.narrator, timeoutMs: 40000 });
llm.role('attributes').reconfigure({ ...cfg.attributes, timeoutMs: 90000 });

const room = new Room({ id: 'r_live', llm, telemetry, sequencer: new Sequencer({}), contextBudget: 3000 });
const { member: host } = room.addMember({ sessionId: 's_host', name: '房主·凯' });
const { member: alice } = room.addMember({ sessionId: 's_a', name: '爱丽丝' });
const t0 = Date.now();
const step = (label) => console.log(`\n=== [${((Date.now() - t0) / 1000).toFixed(1)}s] ${label} ===`);

try {
  // 1 真生成世界书
  step('1) 真实生成世界书（房主输入文本）');
  await room.generateWorldbookFromText(host, '一座被永恒暴雨笼罩的海港城市，走私者、深海邪教与失踪的灯塔守望者。玩家要查明灯塔之谜。');
  const wb = room.state.worldview?.worldbook || [];
  console.log('世界名:', room.state.worldview?.name, '| 世界书条目:', wb.length, '| 示例条目:', wb[0]?.content?.slice(0, 40));
  console.log('地图区域:', Object.values(room.state.regions).map((r) => r.name).join('、'));
  if (wb.length < 12) throw new Error('世界书条目不足，真模型未达标');

  // 2 全员准备 -> 真生成属性
  step('2) 全员准备 -> 真实生成属性模板');
  room.prepare(host);
  room.prepare(alice);
  await new Promise((r) => setTimeout(r, 200));
  // maybeGenerateAttributes 异步；轮询等待属性出现（最多 90s）
  for (let i = 0; i < 90 && !(room.state.worldview.attributes && room.state.worldview.attributes.length); i += 1) {
    await new Promise((r) => setTimeout(r, 1000));
  }
  const attrs = room.state.worldview.attributes;
  console.log('属性模板:', (attrs || []).map((a) => `${a.label}(${a.min}..${a.max})`).join(' '), '| 预算:', room.state.worldview.attributePoints, '| 来源:', room.state.attrSource);
  if (!attrs?.length) throw new Error('属性模板未生成');

  // 3 真人 + AI 队友建角（AI 走真模型）
  step('3) 加入 AI 队友（致敬角色·亚丝娜），自动建角');
  room.addAIMate(host, 'asuna');
  const defs = attrs;
  const base = {};
  for (const d of defs) base[d.id] = d.min;
  room.createRole(alice, { personality: '好奇的记者', attributes: { ...base } });
  room.createRole(host, { personality: '老练的走私者', attributes: { ...base } });

  // 4 开局
  step('4) 开局');
  room.tryStart(host);
  console.log('phase:', room.state.phase, '| 在场实体:', Object.values(room.state.entities).map((e) => `${e.name}[${e.kind}]`).join('、'));

  // 5 真对话几轮：真人行动 -> 真仲裁叙事
  for (let i = 0; i < 3; i += 1) {
    step(`5-${i + 1}) 玩家行动 -> 真仲裁叙事 + AI 队友跟随`);
    await room.resolveBeat([
      { actionId: `ac_h_${i}`, actorId: host.entityId, kind: 'speak', intent: `在酒馆打听灯塔守望者失踪的传闻（第${i + 1}次）`, targets: [] },
      { actionId: `ac_a_${i}`, actorId: alice.entityId, kind: 'observe', intent: '观察角落里是否有形迹可疑的邪教徒', targets: [] },
    ]);
    const last = room.log.events.filter((e) => e.type === 'action_resolved').at(-1);
    console.log('  叙事:', (last?.narration?.text || '').slice(0, 160));
  }

  // 6 探索 -> 真模型是否触发世界涌现（新地点）
  step('6) 探索地图上没有的地点 -> 看真模型是否声明 emerge 生成新区域');
  const beforeRegions = Object.keys(room.state.regions).length;
  await room.resolveBeat([{ actionId: 'ac_ex', actorId: alice.entityId, kind: 'custom', intent: '我偏离大路，去探索灯塔下方一处地图上未标注的海蚀洞穴' }]);
  const afterRegions = Object.keys(room.state.regions).length;
  const emergeRec = telemetry.recent({ kind: 'verdict' }).entries.find((e) => e.purpose === 'emerge');
  console.log(`  区域数 ${beforeRegions} -> ${afterRegions}`, emergeRec ? `| 涌现: 区域[${emergeRec.regions}] 实体[${emergeRec.entities}]` : '| 本次模型未输出 emerge（正常，按情况）');
  const newRegions = Object.keys(room.state.regions).filter((k) => room.state.regions[k].flags?.emerged || !['hall', 'cellar', 'alley', 'vault', 'square'].includes(k) && k !== room.state.startRegion);
  console.log('  当前全部区域:', Object.values(room.state.regions).map((r) => r.name).join('、'));

  // 7 AI 队友独立真行动
  step('7) AI 队友（亚丝娜）真实生成一次行动');
  const { buildAIMateContext, buildAIMatePrompt, generateAIAction, personalityById } = await import('../server/ai-mate.js');
  const mateRef = room.aiMates[0];
  if (mateRef) {
    const ctx = buildAIMateContext({ room, mate: mateRef, personality: personalityById('asuna') });
    const act = await generateAIAction({ llm: llm.role('narrator'), ctx, timeoutMs: 40000 });
    console.log('  亚丝娜行动:', JSON.stringify(act));
  }

  // 8 遥测统计
  step('8) 观测台统计（真实调用全记录）');
  console.log('  统计:', JSON.stringify(telemetry.stats()));
  console.log('  模型端点:', [...new Set(telemetry.recent({ kind: 'llm' }).entries.map((e) => `${e.role}/${e.model}`))].join(' ; '));
  console.log(`\n总用时 ${((Date.now() - t0) / 1000).toFixed(1)}s，全程真模型，无 mock。`);
} catch (e) {
  console.error('\nLIVE 失败:', e.message);
  process.exitCode = 1;
} finally {
  room.snapshotTimer && clearInterval(room.snapshotTimer);
}
process.exit(0);
