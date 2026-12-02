// Verify the previously-broken step: real LLM worldbook generation via the 'attributes' role.
import { createLlmManager } from '../server/llm-manager.js';

const dataDir = '/home/kali/prism-tavern/data';
const llm = createLlmManager({ dataDir, fallback: {} });
console.log('attributes 角色:', llm.role('attributes').model, 'enabled=', llm.role('attributes').enabled);

const start = Date.now();
const text = '一座建在巨大鲸鱼遗骸上的悬崖小镇，每逢月圆夜潮水会倒流上天，居民靠捕捞落星为生';
try {
  const res = await llm.role('attributes').chatJson({
    messages: [
      { role: 'system', content: '你是一名跑团世界构建师。只输出一个合法 JSON 对象。' },
      { role: 'user', content: `根据下面一句话构建微型世界，输出 JSON：{"name":string,"summary":string,"regions":[{"id":string,"name":string,"connectsTo":[string],"desc":string}],"startRegion":string}\n\n${text}` },
    ],
    timeoutMs: 90000,
  });
  const parsed = JSON.parse(res.content);
  console.log(`成功 ${(Date.now() - start) / 1000}s`);
  console.log('  世界名:', parsed.name);
  console.log('  地图区域:', (parsed.regions || []).map((r) => r.name).join(' / '));
  console.log('  起始区域:', parsed.startRegion);
} catch (e) {
  console.log(`失败 ${(Date.now() - start) / 1000}s:`, e.message);
  process.exitCode = 1;
}