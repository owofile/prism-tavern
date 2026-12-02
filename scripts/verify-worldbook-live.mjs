import { readFileSync } from 'node:fs';
import { createLlmManager } from '/home/kali/prism-tavern/server/llm-manager.js';
import { createAiTelemetry } from '/home/kali/prism-tavern/server/ai-telemetry.js';
import { Room } from '/home/kali/prism-tavern/server/room.js';
import { Sequencer } from '/home/kali/prism-tavern/server/sequencer.js';

const dataDir = '/home/kali/prism-tavern/data';
const cfg = JSON.parse(readFileSync(dataDir + '/llm-config.json', 'utf8'));
const telemetry = createAiTelemetry({ dataDir: null });
const llm = createLlmManager({ dataDir: null, fallback: {}, onCall: telemetry.onCall });
llm.role('narrator').reconfigure({ ...cfg.roles.narrator, timeoutMs: 30000 });
llm.role('attributes').reconfigure({ ...cfg.roles.attributes, timeoutMs: 90000 });
console.log('narrator=', cfg.roles.narrator.model, 'attributes=', cfg.roles.attributes.model);

const room = new Room({ id: 'r_wblive', llm, telemetry, sequencer: new Sequencer({}), snapshotIntervalMs: 99999999 });
const { member: host } = room.addMember({ sessionId: 'h', name: '测试房主' });
const t0 = Date.now();
try {
  const ok = await room.generateWorldbookFromText(host, '赛博朋克都市，巨型企业掌控一切，地下反抗军用义体与黑客技术对抗。请包含境界/力量体系、多个势力与重要NPC、隐藏的真相。');
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const wb = room.state.worldview?.worldbook || [];
  const secret = wb.filter((e) => e.layer === 'secret').length;
  console.log(`WORLD BOOK ok=${ok} entries=${wb.length} secret=${secret} phase=${room.state.phase} 用时=${secs}s`);
  const call = telemetry.recent({ kind: 'llm' }).entries.find((e) => e.purpose === 'worldbook');
  console.log('telemetry worldbook: model=', call?.model, 'api=', call?.api, 'ok=', call?.ok, 'ms=', call?.ms, 'outLen=', (call?.out || '').length);
  const npcs = Object.values(room.state.entities).filter((e) => e.kind === 'npc').length;
  console.log('NPC installed=', npcs);
} catch (e) {
  console.log('WORLD BOOK ERR', e.message);
}
room.snapshotTimer && clearInterval(room.snapshotTimer);
process.exit(0);
