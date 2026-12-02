// 叙事预设（L0）：主 API（narrator）的提示词预设管理与注入。
// 预设为 system 消息片段或 few-shot 对话对，注入 assembleContext 的 system prompt / 预填充；仅主 API（仲裁/叙事）使用。
// 本模块【不内置任何预设内容】：默认由用户在管理面板自行新增（system / user / assistant 预设，可启用、编辑、删除）；
// 状态持久化 data/narrator-presets.json。若将来加入内置预设，builtin: true 的内容受保护（可停用，不可删/改）。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { log } from './logger.js';

// 内置预设清单：当前为空（预设内容由使用者在管理面板自行编写，项目不内置任何第三方提示词文本）。
// 结构：{ id, name, role: 'system' | 'user' | 'assistant', builtin: true, enabled, content }
export const BUILTIN_NARRATOR_PRESETS = [];

function validatePreset(preset) {
  if (!preset || typeof preset !== 'object') throw new Error('preset 必须是对象');
  const id = String(preset.id ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('preset id 非法（字母/数字/_/-，1..64 位）');
  const name = String(preset.name ?? '').trim().slice(0, 64);
  if (!name) throw new Error('preset name 不能为空');
  const content = String(preset.content ?? '').slice(0, 20000);
  const role = ['system', 'user', 'assistant'].includes(preset.role) ? preset.role : 'system';
  return {
    id,
    name,
    role,
    builtin: Boolean(preset.builtin),
    enabled: preset.enabled !== false,
    content,
  };
}

export function createNarratorPresets({ dataDir = null } = {}) {
  const cfgFile = dataDir ? resolve(dataDir, 'narrator-presets.json') : null;
  // 自定义预设（运行时增删改）；内置预设见 BUILTIN_NARRATOR_PRESETS（当前为空）
  let custom = [];
  // 启用状态覆盖
  const enabledMap = {};

  function load() {
    if (!cfgFile || !existsSync(cfgFile)) return;
    try {
      const saved = JSON.parse(readFileSync(cfgFile, 'utf8'));
      if (Array.isArray(saved?.custom)) {
        custom = saved.custom.map(validatePreset).filter((p) => !p.builtin);
      }
      if (saved?.enabled && typeof saved.enabled === 'object') {
        for (const [id, on] of Object.entries(saved.enabled)) enabledMap[id] = on !== false;
      }
      if (custom.length) log.info('llm', `已加载叙事预设：自定义 ${custom.length}`);
    } catch (error) {
      log.warn('llm', `叙事预设读取失败 ${cfgFile}: ${error?.message ?? error}`);
    }
  }

  function persist() {
    if (!cfgFile) return;
    try {
      mkdirSync(dirname(cfgFile), { recursive: true });
      const all = list();
      writeFileSync(
        cfgFile,
        JSON.stringify({ custom, enabled: Object.fromEntries(all.map((p) => [p.id, p.enabled])) }, null, 2),
        { mode: 0o600 },
      );
    } catch (error) {
      log.warn('llm', `叙事预设写入失败 ${cfgFile}: ${error?.message ?? error}`);
    }
  }

  function list() {
    // 内置按定义顺序在前（few-shot 顺序敏感，不可重排），自定义按加入顺序在后。
    const all = [...BUILTIN_NARRATOR_PRESETS.map((p) => ({ ...p })), ...custom.map((p) => ({ ...p }))].map((p) => ({
      ...p,
      enabled: p.id in enabledMap ? enabledMap[p.id] : p.enabled,
    }));
    return all;
  }

  // 启用的预设文本（按顺序），兼容纯文本场景。
  function enabledTexts() {
    return list()
      .filter((p) => p.enabled && p.content.trim())
      .map((p) => p.content.trim());
  }

  // 启用的预设（带 role，按顺序）：system 注入 system 顶部，user/assistant 作为 few-shot 预填充对话对。
  function enabledPresets() {
    return list()
      .filter((p) => p.enabled && p.content.trim())
      .map((p) => ({ role: p.role, content: p.content.trim() }));
  }

  function get(id) {
    return list().find((p) => p.id === id) ?? null;
  }

  function set(id, patch = {}) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('preset id 非法');
    const existing = get(id);
    if (!existing) throw new Error(`unknown-preset: ${id}`);
    if (patch.enabled !== undefined) enabledMap[id] = patch.enabled !== false;
    if (patch.content !== undefined && !existing.builtin) {
      const idx = custom.findIndex((p) => p.id === id);
      if (idx >= 0) custom[idx] = validatePreset({ ...custom[idx], content: patch.content });
    }
    if (patch.name !== undefined && !existing.builtin) {
      const idx = custom.findIndex((p) => p.id === id);
      if (idx >= 0) custom[idx] = validatePreset({ ...custom[idx], name: patch.name });
    }
    persist();
    return get(id);
  }

  function add(preset) {
    const p = validatePreset({ ...preset, builtin: false });
    if (get(p.id)) throw new Error(`preset 已存在: ${p.id}`);
    custom.push(p);
    persist();
    return get(p.id);
  }

  function remove(id) {
    const existing = get(id);
    if (!existing) throw new Error(`unknown-preset: ${id}`);
    if (existing.builtin) throw new Error('内置预设不可删除（可停用）');
    custom = custom.filter((p) => p.id !== id);
    delete enabledMap[id];
    persist();
    return true;
  }

  load();

  return { list, get, enabledTexts, enabledPresets, set, add, remove };
}
