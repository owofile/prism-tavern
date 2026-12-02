// LLM 供应商适配：OpenAI 兼容 /v1/chat/completions（服务端代理路线，DOC-03 3.3）。
// 未配置密钥时返回 enabled=false，仲裁自动走纯规则降级。
import { log } from './logger.js';

export function normalizeBaseUrl(input) {
  const raw = String(input ?? '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  // 已含版本段（/v1、/v2、/v3.1 等）则不再追加 /v1
  if (/\/(?:v\d+(?:\.\d+)?)$/i.test(raw)) return raw;
  return `${raw}/v1`;
}

// 仅取 baseUrl 的 host（脱敏端点标识，不含路径/query/key），供观测台显示"用的哪个 API"。
export function hostOf(baseUrl) {
  try {
    return new URL(normalizeBaseUrl(baseUrl)).host || '';
  } catch {
    return '';
  }
}

// 只对"重试有意义"的瞬时故障返回 true。
// 超时/aborted 故意排除：那意味着模型本身慢，重试只会让回合等待翻倍（世界书一次 50s 超时不应变 100s）。
// DNS 抖动（getaddrinfo EAI_AGAIN）与连接超时也视为瞬时：免费网关/移动网络偶发，重试常能成功。
function isTransientLlmError(message) {
  const text = String(message ?? '');
  return /fetch failed|failed to fetch|network|socket|econn|eai_again|getaddrinfo|llm-empty|http-429|http-5\d\d/i.test(text);
}

// 慢/不稳网关容忍：undici 默认连接超时仅 10s，免费网关（如 tokenrhythm）连接偶发超 10s，
// 会被提前掐断导致叙事降级（fetch failed / UND_ERR_CONNECT_TIMEOUT）。
// 这里尽力创建一个"耐心"的 dispatcher（连接/响应超时放宽），不可用时退回全局 fetch（不抛错不阻塞）。
let patientDispatcher = null;
let patientDispatcherPromise = null;
function getPatientDispatcher() {
  if (patientDispatcherPromise) return patientDispatcherPromise;
  patientDispatcherPromise = (async () => {
    const candidates = ['undici', '/usr/share/nodejs/undici/index.js']; // 常规依赖 -> Debian/Kali 系统包
    for (const mod of candidates) {
      try {
        const m = await import(mod);
        if (m?.Agent) {
          patientDispatcher = new m.Agent({
            connect: { timeout: 60000 },
            headersTimeout: 120000,
            bodyTimeout: 120000,
          });
          return patientDispatcher;
        }
      } catch {
        /* try next */
      }
    }
    return null;
  })();
  return patientDispatcherPromise;
}

export function createLlmClient({ baseUrl, apiKey, model, timeoutMs = 30000, responseFormat = { type: 'json_object' }, role = null, onCall = null } = {}) {
  const cfg = { baseUrl, apiKey, model, timeoutMs, responseFormat, role, onCall };

  async function chatJson({ messages, temperature = 0.7, telemetry = null, timeoutMs = null } = {}) {
    const enabledNow = Boolean(normalizeBaseUrl(cfg.baseUrl) && cfg.apiKey && cfg.model);
    if (!enabledNow) throw new Error('llm-not-configured');
    const started = Date.now();
    const useTimeout = Number(timeoutMs) > 0 ? Number(timeoutMs) : cfg.timeoutMs;
    const emit = (extra) => {
      try {
        cfg.onCall?.({
          role: cfg.role ?? undefined,
          model: cfg.model,
          api: hostOf(cfg.baseUrl),
          temperature,
          ...(telemetry || {}),
          ...extra,
        });
      } catch {
        /* 遥测失败不影响主流程 */
      }
    };
    try {
      const payload = {
        model: cfg.model,
        messages,
        temperature,
        stream: false,
      };
      if (cfg.responseFormat) payload.response_format = cfg.responseFormat;
      const dispatcher = await getPatientDispatcher();
      const response = await fetch(`${normalizeBaseUrl(cfg.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(useTimeout),
        ...(dispatcher ? { dispatcher } : {}),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`llm-http-${response.status}: ${detail.slice(0, 200)}`);
      }
      const data = await response.json();
      const message = data?.choices?.[0]?.message;
      const content = message?.content;
      const reasoning = message?.reasoning_content ?? message?.reasoning ?? undefined;
      if (typeof content !== 'string' || !content.trim()) throw new Error('llm-empty');
      emit({ ms: Date.now() - started, ok: true, usage: data.usage ?? null, in: messages, out: content, reasoning });
      log.info('llm', `模型响应 ${cfg.model} ${Date.now() - started}ms tokens=${data?.usage?.total_tokens ?? '?'}`);
      return { content, usage: data.usage ?? null };
    } catch (error) {
      emit({ ms: Date.now() - started, ok: false, error: error?.message ?? String(error), in: messages });
      log.warn('llm', `模型调用失败 ${cfg.model} ${Date.now() - started}ms: ${error?.message ?? error}`);
      throw error;
    }
  }

  // 瞬时故障（断连/超时/空响应/限流/5xx）自动重试一次：真模型跑团中 neohorse 频繁出现
  // "fetch failed" 与偶发 >50s，一次重试即可让多数回合不降级，避免叙事掉成规则模板。
  async function chatJsonWithRetry(args) {
    try {
      return await chatJson(args);
    } catch (error) {
      if (!isTransientLlmError(error?.message)) throw error;
      log.info('llm', `瞬时故障，自动重试 ${cfg.model}: ${error?.message ?? error}`);
      return chatJson(args);
    }
  }

  return {
    get enabled() {
      return Boolean(normalizeBaseUrl(cfg.baseUrl) && cfg.apiKey && cfg.model);
    },
    get model() {
      return cfg.model || '';
    },
    reconfigure(next = {}) {
      Object.assign(cfg, next);
      return this;
    },
    chatJson: chatJsonWithRetry,
    chatJsonOnce: chatJson, // 供测试/诊断拿到不重试的单次调用
    _cfg: cfg,
  };
}
