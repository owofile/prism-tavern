// LLM 配置管理（L3）：多角色运行时配置 + 持久化 + 预设 + 连通测试。
// 不同 key 负责不同工作（role）：narrator=仲裁/叙事，attributes=属性模板生成。
// 每个角色独立 client（baseUrl/apiKey/model），互不影响；持久化 data/llm-config.json。
// 顶层 enabled/model/chatJson 代理到 narrator（默认角色），保证 hub/room/health 无感。
//
// ★ 模型选择原则（重要，勿违反）：本项目的模型配置【只用免费模型】。
//   当前设计（data/llm-config.json）narrator=bailu-auto、attributes=egg-alpha 系列，均为免费额度。
//   tokenrhythm.studio 网关下【免费】模型仅：neohorse-1.5-flash-preview / egg-alpha-004 / xing4.1-preview。
//   其余（deepseek-flash、glm-*、qwen*、kimi-*、minimax-*、seed-*、mimo-*、longcat、hy4、ling-* 等）【都收费】，
//   按 token 计价（如 deepseek-flash ¥2/百万输入 + ¥8/百万输出），一律【禁止写入配置】。
//   若某免费模型下线（如 egg-alpha-003 已 MODEL_NOT_AVAILABLE），只能换到另一个【免费】模型，不得换收费模型。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createLlmClient } from './llm.js';
import { log } from './logger.js';

// 角色清单：每角色独立配置，各司其职。
export const LLM_ROLES = [
  { id: 'narrator', label: '仲裁 / 叙事', desc: '裁决行动并产出叙事（核心玩法）' },
  { id: 'attributes', label: '属性生成', desc: '按世界观生成角色属性维度' },
];

// 内置预设：仅快速填充 baseUrl+model；key 除公开/已有外留空，由用户填写（不入库）。
export const LLM_PRESETS = [
  {
    id: 'xingchen',
    name: '讯飞星火 Spark X2.6 · 实测可用',
    baseUrl: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
    apiKey: '',
    model: 'spark-x2.6',
    responseFormat: null, // 星火 MaaS 不支持 response_format（带它返回 404）
  },
  {
    id: 'bailucode',
    name: '白鹿 Bailu Auto · 实测可用（私有化部署）',
    baseUrl: 'https://bailucode.com/openapi',
    apiKey: '',
    model: 'bailu-auto',
  },
  {
    id: 'sensenova',
    name: '商汤日日新 SenseNova 6.8 Flash Lite · 免费已测通',
    baseUrl: 'https://token.sensenova.cn/v1',
    apiKey: '',
    model: 'sensenova-6.8-flash-lite',
  },
  {
    id: 'tokenrhythm-neohorse',
    name: 'TokenRhythm NeoHorse-1.5-Flash-Preview · 免费已测通',
    baseUrl: 'https://tokenrhythm.studio/v1',
    apiKey: '',
    model: 'neohorse-1.5-flash-preview',
  },
  {
    id: 'tokenrhythm-egg',
    name: 'TokenRhythm Egg Alpha 003 · 免费已测通',
    baseUrl: 'https://tokenrhythm.studio/v1',
    apiKey: '',
    model: 'egg-alpha-003',
  },
  {
    id: 'tokenrhythm-jev4b',
    name: 'TokenRhythm NeoHorse-Jev-4B · 决策模型（/v1/decision 特殊端点，需另配）',
    baseUrl: 'https://tokenrhythm.studio/v1',
    apiKey: '',
    model: 'NeoHorse-Jev-4B',
  },
];

function maskKey(key) {
  if (!key) return '';
  return key.length <= 10 ? `${key.slice(0, 2)}…${key.slice(-2)}` : `${key.slice(0, 6)}…${key.slice(-4)}`;
}

function emptyRoleCfg() {
  return { baseUrl: '', apiKey: '', model: '', responseFormat: null, timeoutMs: 30000 };
}

function toClientCfg(cfg) {
  return {
    baseUrl: cfg.baseUrl ?? '',
    apiKey: cfg.apiKey ?? '',
    model: cfg.model ?? '',
    responseFormat: cfg.responseFormat,
    timeoutMs: cfg.timeoutMs ?? 30000,
  };
}

export function createLlmManager({ dataDir = null, fallback = {}, onCall = null } = {}) {
  const cfgFile = dataDir ? resolve(dataDir, 'llm-config.json') : null;
  // 每角色一个 client；fallback（env/.env）默认给 narrator，其余空。
  const clients = {};
  for (const role of LLM_ROLES) {
    clients[role.id] = createLlmClient({
      ...(role.id === 'narrator' ? toClientCfg(fallback) : emptyRoleCfg()),
      role: role.id,
      onCall,
    });
  }

  function clientCfg(id) {
    return {
      baseUrl: clients[id]._cfg.baseUrl,
      apiKey: clients[id]._cfg.apiKey,
      model: clients[id]._cfg.model,
      responseFormat: clients[id]._cfg.responseFormat,
      timeoutMs: clients[id]._cfg.timeoutMs,
    };
  }

  function load() {
    if (!cfgFile || !existsSync(cfgFile)) return;
    try {
      const saved = JSON.parse(readFileSync(cfgFile, 'utf8'));
      if (saved?.roles && typeof saved.roles === 'object') {
        for (const role of LLM_ROLES) {
          const r = saved.roles[role.id];
          if (r && (r.baseUrl || r.apiKey || r.model)) clients[role.id].reconfigure(toClientCfg(r));
        }
      } else if (saved?.baseUrl || saved?.apiKey || saved?.model) {
        // 旧单层格式 → 迁移为 narrator
        clients.narrator.reconfigure(toClientCfg(saved));
      }
      log.info('llm', `已加载持久 LLM 配置：${LLM_ROLES.map((r) => `${r.id}=${clients[r.id].model || '-'}`).join(' ')}`);
    } catch (error) {
      log.warn('llm', `LLM 配置读取失败 ${cfgFile}: ${error?.message ?? error}`);
    }
  }

  function persist() {
    if (!cfgFile) return;
    try {
      mkdirSync(dirname(cfgFile), { recursive: true });
      const roles = {};
      for (const role of LLM_ROLES) roles[role.id] = clientCfg(role.id);
      writeFileSync(cfgFile, JSON.stringify({ roles }, null, 2), { mode: 0o600 });
    } catch (error) {
      log.warn('llm', `LLM 配置写入失败 ${cfgFile}: ${error?.message ?? error}`);
    }
  }

  function get() {
    const roles = {};
    for (const role of LLM_ROLES) {
      const cfg = clientCfg(role.id);
      roles[role.id] = {
        baseUrl: cfg.baseUrl,
        apiKey: maskKey(cfg.apiKey),
        model: cfg.model,
        enabled: clients[role.id].enabled,
        source: cfgFile && existsSync(cfgFile) ? 'persisted' : 'env',
      };
    }
    return { roles, roleList: LLM_ROLES, configFile: cfgFile };
  }

  // 脱敏/占位形态的 key（前端回传 get() 给的 sk-****）必须视为"未修改"，
  // 否则一次保存就会把真实密钥覆盖成掩码，导致模型静默不可用（表现为生成一直卡住）。
  function isMaskedKey(key) {
    return typeof key === 'string' && /[*]{2,}|…/.test(key.trim());
  }

  function set(next = {}) {
    const id = next.role || 'narrator';
    if (!clients[id]) throw new Error(`unknown-role: ${id}`);
    const prev = clientCfg(id);
    const incomingKey = next.apiKey ?? '';
    const apiKey = isMaskedKey(incomingKey) || incomingKey.trim() === '' ? prev.apiKey : incomingKey.trim();
    clients[id].reconfigure({
      baseUrl: next.baseUrl ?? '',
      apiKey,
      model: next.model ?? '',
      responseFormat: next.responseFormat !== undefined ? next.responseFormat : prev.responseFormat,
      timeoutMs: next.timeoutMs ?? prev.timeoutMs,
    });
    persist();
    log.info('llm', `LLM 配置更新 [${id}]：${clients[id]._cfg.model} @ ${clients[id]._cfg.baseUrl} enabled=${clients[id].enabled}`);
    return get();
  }

  async function test(cfg = {}) {
    const role = clients[cfg.role] ? cfg.role : null;
    // 前端回传的可能是脱敏掩码或空：此时用该角色已保存的真实密钥，否则"测试连接"永远报缺 key。
    const storedKey = role ? clientCfg(role).apiKey : '';
    const testKey = isMaskedKey(cfg.apiKey) || (cfg.apiKey ?? '').trim() === '' ? storedKey : cfg.apiKey.trim();
    const probe = createLlmClient({
      baseUrl: cfg.baseUrl,
      apiKey: testKey,
      model: cfg.model,
      timeoutMs: 20000,
      responseFormat: cfg.responseFormat !== undefined ? cfg.responseFormat : { type: 'json_object' },
    });
    if (!probe.enabled) return { ok: false, latency: 0, error: '请填写完整的 baseUrl / apiKey / model' };
    const started = Date.now();
    try {
      await probe.chatJson({
        messages: [{ role: 'user', content: '只输出一个合法 JSON 对象：{"ok":true}' }],
        temperature: 0.2,
      });
      return { ok: true, latency: Date.now() - started };
    } catch (error) {
      return { ok: false, latency: Date.now() - started, error: String(error?.message ?? error).slice(0, 240) };
    }
  }

  load();

  return {
    // 顶层兼容（默认 narrator）：hub/room/health 无感
    get enabled() {
      return clients.narrator.enabled;
    },
    get model() {
      return clients.narrator.model;
    },
    chatJson: (args) => clients.narrator.chatJson(args),
    // 多角色
    role: (id) => clients[id] ?? createLlmClient({ ...emptyRoleCfg(), role: id, onCall }),
    listRoles: () => LLM_ROLES,
    get,
    set,
    test,
    listPresets: () => LLM_PRESETS,
  };
}
