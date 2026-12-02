// 零构建前端：WS 连接、三通道渲染、地图与行动条。
// 约束（DOC-03 3.4）：流式渲染自调度并退避，不用 requestAnimationFrame。
const $ = (id) => document.getElementById(id);

const STATUS_LABEL = {
  alive: '正常',
  incapacitated: '濒死',
  dead: '死亡',
  captured: '被俘',
  mind_controlled: '受控',
  retired: '退场',
};

const KIND_LABEL = { player: '玩家', npc: 'NPC', item: '物品' };
const KIND_ACTION_LABEL = { speak: '说话', use: '行动', attack: '攻击', observe: '观察', custom: '自定义', move: '移动' };

// 叙事 AI 输出的位置标记（TASK-03）：[位置]layer1 / [位置:阿比斯之渊]，前端据此更新地图当前区域。
const POSITION_MARKER = /\[位置[:：]\s*([^\]【\n]{1,32})\]/g;

const PHASE_LABEL = {
  lobby: '大厅',
  worldbook: '世界书',
  creating: '捏角色',
  ready: '已就绪',
  playing: '进行中',
  ended: '已结束',
};

// 地图布局（DOC-19 修正）：按区域图 BFS 深度垂直分层（锚点=当前区域在最上，逐层向下），
// 同一深度的区域横向展开。替代硬编码 MAP_LAYOUT（旧 ID 已失效，圆形 fallback 让阿比斯层散乱、且只能显示原始 id 标签）。
function computeMapLayout(regions, anchorId) {
  const ids = Object.keys(regions);
  if (!ids.length) return new Map();
  const anchor = regions[anchorId] ? anchorId : ids[0];
  const depth = new Map([[anchor, 0]]);
  const queue = [anchor];
  while (queue.length) {
    const id = queue.shift();
    const d = depth.get(id);
    for (const to of regions[id]?.connectsTo ?? []) {
      if (!regions[to] || depth.has(to)) continue;
      depth.set(to, d + 1);
      queue.push(to);
    }
  }
  const byDepth = new Map();
  for (const [id, d] of depth) {
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(id);
  }
  const maxDepth = Math.max(1, ...byDepth.keys());
  const W = 280;
  const H = 200;
  const mX = 44;
  const mY = 24;
  const layout = new Map();
  for (const [d, group] of byDepth) {
    const y = mY + (d / maxDepth) * (H - mY * 2);
    group.forEach((id, i) => {
      const x = group.length === 1 ? W / 2 : mX + (i / (group.length - 1)) * (W - mX * 2);
      layout.set(id, { x, y });
    });
  }
  return layout;
}

const session = loadSession();
const state = {
  ws: null,
  roomId: session.roomId || 'r_tavern',
  me: null,
  seq: 0,
  snapshot: null,
  // TASK-02 流式：welcome 时的服务端 seq 作为"重放 vs 新到"分界。seq>threshold 才是新到事件（流式），
  // resume 重放的历史（seq<=threshold）直接全文渲染不流式。-1 表示尚未进房。
  streamThreshold: -1,
  retry: 0,
  reconnectTimer: null,
  joined: false,
  pending: new Set(),
  card: session.card || null,
  // M8 准备大厅
  phase: 'lobby',
  worldview: null,
  lobbyMembers: [],
  roleAttrs: {},
  attrReady: false,
  // 丰富化：世界书（房间级，房主生成/编辑）、属性来源（llm/preset/default）
  worldbook: { entries: [], storyline: '' },
  attrSource: '',
  ownAttributes: null,
  // 叙事预设：主 API 提示词预设，全员可改
  narratorPresets: [],
  // 世界模板（保存/复用世界地基）
  worldTemplates: [],
  worldTemplatesLoaded: false,
};

function loadSession() {
  try {
    return JSON.parse(localStorage.getItem('prism.session') || '{}') || {};
  } catch {
    return {};
  }
}

function saveSession(patch) {
  const next = { ...loadSession(), ...patch };
  localStorage.setItem('prism.session', JSON.stringify(next));
  return next;
}

function seqKey(roomId) {
  return `prism.seq.${roomId}`;
}

function storedSeq(roomId) {
  return Number(localStorage.getItem(seqKey(roomId)) || 0);
}

function setSeq(seq) {
  state.seq = seq;
  localStorage.setItem(seqKey(state.roomId), String(seq));
}

// 自调度渲染队列：上一帧没渲染完就不排新帧，按耗时在 60..500ms 之间退避。
// 智能跟随底部：仅当用户原本贴近底部时才随新消息滚动，避免打断上滑查看历史；
// 容器隐藏(移动端 Tab 非当前面板)时记录待跟随，切回可见再补滚。
function createRenderQueue(container) {
  let pending = [];
  let timer = null;
  let following = true; // 用户是否在跟随最新
  const nearBottom = () => {
    if (container.clientHeight === 0) return following; // 不可见：维持上次判断
    return container.scrollHeight - container.scrollTop - container.clientHeight < 120;
  };
  const scrollDown = () => {
    container.scrollTop = container.scrollHeight;
  };
  function flush() {
    timer = null;
    const start = performance.now();
    const wasFollowing = following;
    while (pending.length) {
      container.appendChild(pending.shift());
      if (performance.now() - start > 12) break;
    }
    if (wasFollowing && container.clientHeight > 0) scrollDown();
    if (pending.length) {
      const cost = performance.now() - start;
      schedule(Math.min(500, Math.max(60, cost * 2)));
    }
  }
  function schedule(delay) {
    if (timer) return;
    timer = setTimeout(flush, delay);
  }
  container.addEventListener('scroll', () => {
    following = nearBottom();
  });
  return {
    push(node) {
      pending.push(node);
      if (!timer) schedule(0);
    },
    clear() {
      pending = [];
      following = true;
      container.textContent = '';
    },
    // 面板切回可见/进入时调用：滚到底并恢复跟随。
    scrollToBottom() {
      following = true;
      if (container.clientHeight > 0) scrollDown();
      else requestAnimationFrame(scrollDown);
    },
  };
}

const publicQueue = createRenderQueue($('stream'));
const privateQueue = createRenderQueue($('private-stream'));

function toast(text, isError = false) {
  const el = $('toast');
  el.textContent = text;
  el.className = `toast${isError ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function setConnBadge(text, tone = '') {
  const el = $('conn-badge');
  el.textContent = text;
  el.className = `badge${tone ? ' ' + tone : ''}`;
}

function setBadge(id, text, visible, tone = 'warn') {
  const el = $(id);
  if (!visible) {
    el.classList.add('hidden');
    return;
  }
  el.textContent = text;
  el.className = `badge ${tone}`;
}

// ------- 连接 -------

function connect() {
  clearTimeout(state.reconnectTimer);
  setConnBadge('连接中');
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const ws = new WebSocket(url);
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.retry = 0;
    const hello = {
      type: 'hello',
      roomId: state.roomId,
      token: session.token || '',
      sessionId: session.sessionId || '',
      name: session.name || '无名者',
    };
    if (state.card) hello.card = state.card;
    ws.send(JSON.stringify(hello));
  });

  ws.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    handleMessage(message);
  });

  ws.addEventListener('close', () => {
    setConnBadge('已断开', 'warn');
    setBadge('busy-badge', '', false);
    if (!state.joined) return;
    const delay = Math.min(10000, 1000 * 2 ** state.retry);
    state.retry += 1;
    setConnBadge(`${Math.round(delay / 1000)} 秒后重连`, 'warn');
    state.reconnectTimer = setTimeout(connect, delay);
  });
}

function handleMessage(message) {
  switch (message.type) {
    case 'welcome':
      onWelcome(message);
      break;
    case 'event':
      onEvent(message);
      break;
    case 'snapshot':
      applySnapshot(message.state, message.turn);
      break;
    case 'presence':
      break;
    case 'action.accepted':
      if (message.verdict) {
        toast(message.reason || '动作已成立');
      } else {
        toast(`动作已入队（beat ${message.beat}）`);
      }
      state.pending.delete(message.actionId);
      break;
    case 'action.rejected':
      toast(message.reason || '动作被拒绝', true);
      state.pending.delete(message.actionId);
      break;
    case 'state.rejected':
      toast(`${message.reason}（${message.code}）`, true);
      break;
    case 'gm.busy':
      if (message.queued > 0) setBadge('busy-badge', `裁决中 · 队列 ${message.queued}`, true, 'busy');
      else setBadge('busy-badge', '', false);
      break;
    case 'turn.state':
      renderTurn(message);
      break;
    case 'phase.changed':
      renderPhase(message);
      break;
    case 'worldview.updated':
      if (message.worldview) {
        state.worldview = message.worldview;
        renderWorldview();
        renderAttrTemplate();
      }
      break;
    case 'worldview.attributes.generating':
      setAttrStatus('generating');
      break;
    case 'worldview.attributes.ready':
      if (state.worldview) {
        state.worldview.attributes = message.attributes || [];
        state.worldview.attributePoints = message.attributePoints;
      }
      state.attrSource = message.source || '';
      renderAttrTemplate();
      break;
    case 'worldbook.generating':
      toast(`正在生成世界书：${message.text || ''}…`);
      setWorldbookGenState('generating');
      break;
    case 'worldbook.ready':
    case 'worldbook.updated':
      setWorldbookGenState('ready');
      $('worldbook-save-status').textContent = '已保存';
      if (state.worldview && typeof message.total === 'number') {
        state.worldview.worldbook = { ...(state.worldview.worldbook || {}), total: message.total };
      }
      renderWorldview();
      break;
    case 'worldbook.failed':
      // 生成失败必须有出口：重置 generating 状态并明确告诉用户原因（否则按钮永久禁用，像卡死）
      setWorldbookGenState('failed');
      toast(`世界书生成失败：${message.error || '未知错误'}`);
      break;
    case 'worldbook.entries':
      if (message.entries) state.worldbook = { entries: message.entries, storyline: message.storyline || '' };
      openWorldbookPanel();
      break;
    case 'world.templates':
      state.worldTemplates = Array.isArray(message.templates) ? message.templates : [];
      state.worldTemplatesLoaded = true;
      renderWorldTemplates();
      break;
    case 'world.saved':
      toast(`已保存世界「${message.template?.name || ''}」，下次可直接载入`);
      setWorldTemplateState('已保存');
      break;
    case 'member.prepared':
      toast(`${message.name || '成员'} 已准备`);
      break;
    case 'role.updated':
      if (message.ok) {
        state.ownAttributes = message.attributes || null;
        toast(`角色已保存（${message.spent}/${message.budget} 点）`);
        renderPhaseActions();
        renderRoleOwn();
      } else if (message.reason) {
        toast(message.reason, true);
      }
      break;
    case 'game.started':
      toast('游戏开始！');
      break;
    case 'game.ended':
      toast(message.reason || '游戏结束');
      break;
    case 'notice':
      if (message.level === 'degraded') setBadge('degraded-badge', '规则裁决', true, 'warn');
      else if (message.level === 'info' && message.text) toast(message.text);
      break;
    case 'pong':
      break;
    case 'error':
      toast(message.message || message.code || '服务器错误', true);
      if (message.code === 'bad_room_token') $('join-error').textContent = '房间口令不正确';
      break;
    default:
      break;
  }
}

function onWelcome(message) {
  state.joined = true;
  state.roomId = message.roomId;
  state.me = message.you;
  state.streamThreshold = message.seq; // TASK-02：此后 seq>threshold 的事件视为"新到"，流式揭示
  saveSession({ sessionId: message.you.sessionId, roomId: message.roomId });

  let from = storedSeq(state.roomId);
  // 服务端重启：快照 seq 小于本地游标，视为一次全新日志
  if (from > message.seq) {
    from = 0;
    publicQueue.clear();
    privateQueue.clear();
  }
  // 先按本地游标定位，再重放；快照用于补齐真值，不推进叙事游标
  setSeq(from);

  $('join-screen').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('room-id').textContent = message.roomId;
  $('you-line').textContent = `你是 ${message.you.name} · ${message.you.role === 'host' ? '房主' : '玩家'}`;
  applySnapshot(message.snapshot, message.turn, false);
  setConnBadge('已连接', 'ok');
  if (!message.snapshot.entities[message.you.entityId]?.name) {
    toast('角色尚未建立，请刷新页面重试', true);
  }

  if (state.ws?.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'resume', lastSeq: from }));
  }
  refreshLlmLine();
}

function refreshLlmLine() {
  fetch('/api/config')
    .then((res) => res.json())
    .then((cfg) => {
      $('llm-line').textContent = cfg.llmAvailable ? '模型已接入' : '模型未接入 · 仲裁走规则降级';
    })
    .catch(() => {});
}

// ------- 渲染 -------

// M8 准备大厅
function renderPhase(message) {
  state.phase = message.phase;
  state.worldview = message.worldview || state.worldview;
  state.lobbyMembers = message.members || [];
  const playing = message.phase === 'playing';
  $('lobby').classList.toggle('hidden', playing);
  $('layout').classList.toggle('hidden', !playing);
  $('composer').classList.toggle('hidden', !playing);
  const label = PHASE_LABEL[message.phase] ?? message.phase;
  $('phase-label').textContent = label;
  $('phase-label').classList.remove('hidden');
  $('lobby-phase').textContent = label;
  renderWorldview();
  renderAttrTemplate();
  renderRolePanel();
  renderRoleOwn();
  renderLobbyMembers();
  renderPhaseActions();
  if (playing) {
    requestAnimationFrame(() => {
      publicQueue.scrollToBottom();
      privateQueue.scrollToBottom();
    });
  }
}

function renderWorldview() {
  const w = state.worldview;
  const info = $('worldview-info');
  const status = $('worldview-status');
  const isHost = state.me?.role === 'host';
  // 世界书生成/传卡/预设：lobby 与 worldbook 阶段都允许房主操作
  const editable = isHost && ['lobby', 'worldbook'].includes(state.phase);
  $('worldbook-gen-row').classList.toggle('hidden', !editable);
  $('worldview-upload-row').classList.toggle('hidden', !editable);
  $('worldview-preset-row').classList.toggle('hidden', !editable);
  // 世界模板：房主在 lobby/worldbook/creating 可保存/载入已存世界
  const wtVisible = isHost && ['lobby', 'worldbook', 'creating'].includes(state.phase);
  $('world-template-row').classList.toggle('hidden', !wtVisible);
  // 保存按钮：已有世界观才可保存
  $('world-save').disabled = !(editable && w?.name);
  if (wtVisible && !state.worldTemplatesLoaded) {
    state.ws?.send(JSON.stringify({ type: 'world.templates' }));
  }
  if (!w || !w.name) {
    info.classList.add('hidden');
    status.classList.remove('hidden');
    status.textContent = '尚未设置世界观卡';
    return;
  }
  status.classList.add('hidden');
  info.classList.remove('hidden');
  $('worldview-name').textContent = w.name;
  // 顶栏房间标识以故事名为主（房间 = 一场故事）
  if (state.roomId) $('room-id').textContent = `${w.name} · ${state.roomId}`;
  $('worldview-scenario').textContent = w.scenario || '';
  $('worldview-goal').textContent = w.goal ? `目标：${w.goal}` : '';
  renderWorldbookStatus(w);
}

// 世界书状态：条目数 + 分类统计 + 房主「查看世界书」按钮。
function renderWorldbookStatus(w) {
  const book = w?.worldbook || {};
  const total = book.total ?? (state.worldbook.entries?.length || 0);
  const el = $('worldbook-status');
  if (!total) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.classList.remove('hidden');
    const counts = book.counts || {};
    const parts = Object.entries(counts).map(([cat, n]) => `${cat}×${n}`);
    el.textContent = `世界书 ${total} 条${parts.length ? `（${parts.join('，')}）` : ''}`;
  }
  const isHost = state.me?.role === 'host';
  $('worldbook-view').classList.toggle('hidden', !isHost || !total);
}

// 世界书生成状态提示（worldbook.generating / ready / failed）。
// 生成可能要 1 分钟（大篇幅结构化 JSON），必须有实时进度，否则用户会当成卡死。
let wbGenTimer = null;
let wbGenStartedAt = 0;

function wbGenTick() {
  const el = $('worldbook-gen-state');
  if (!el) return;
  const s = Math.floor((Date.now() - wbGenStartedAt) / 1000);
  const hint =
    s < 12 ? '正在推演世界观与地图…'
      : s < 35 ? '正在撰写世界书条目与要人档案…'
        : '仍在生成（大篇幅 JSON 通常需要 1 分钟上下），你可以先做别的事';
  el.textContent = `AI 正在编写世界书 · 已 ${s}s · ${hint}`;
}

function setWorldbookGenState(mode) {
  const el = $('worldbook-gen-state');
  if (mode === 'generating') {
    wbGenStartedAt = Date.now();
    wbGenTick();
    if (wbGenTimer) clearInterval(wbGenTimer);
    wbGenTimer = setInterval(wbGenTick, 1000);
    el.textContent = `AI 正在编写世界书 · 已 0s · 正在推演世界观与地图…`;
    $('worldbook-gen').disabled = true;
    return;
  }
  if (wbGenTimer) clearInterval(wbGenTimer);
  wbGenTimer = null;
  el.textContent = '';
  $('worldbook-gen').disabled = false;
}

function setWorldTemplateState(text) {
  const el = $('world-template-state');
  if (el) el.textContent = text || '';
}

// 渲染已保存世界模板下拉（选择载入/删除）
function renderWorldTemplates() {
  const sel = $('world-template-select');
  if (!sel) return;
  const cur = sel.value;
  sel.textContent = '';
  if (!state.worldTemplates.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = '（还没有保存的世界）';
    sel.appendChild(o);
    return;
  }
  for (const t of state.worldTemplates) {
    const o = document.createElement('option');
    o.value = t.id;
    const bits = [];
    bits.push(`${t.worldbookCount} 条目`);
    bits.push(`${t.regionCount} 地`);
    bits.push(`${t.npcCount} NPC`);
    bits.push(t.hasAttributes ? `属性${t.attributePoints ?? '?'}` : '缺属性');
    o.textContent = `${t.name}（${bits.join('·')}）`;
    sel.appendChild(o);
  }
  if (cur && [...sel.options].some((op) => op.value === cur)) sel.value = cur;
}

// 我的属性（玩家可见自己已分配值）：创建后展示只读。
function renderRoleOwn() {
  const box = $('role-own');
  const attrs = state.ownAttributes;
  const defs = state.worldview?.attributes || [];
  if (!attrs || !defs.length) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.classList.remove('hidden');
  box.textContent = '';
  const title = document.createElement('strong');
  title.textContent = '我的属性（已保存）';
  box.appendChild(title);
  const ul = document.createElement('ul');
  ul.className = 'attr-own-list';
  for (const def of defs) {
    const li = document.createElement('li');
    li.textContent = `${def.label}：${attrs[def.id] ?? '-'}`;
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

// 打开世界书查看/编辑面板（房主可编辑，含 GM 私藏）。
function openWorldbookPanel() {
  const modal = $('worldbook-modal');
  const isHost = state.me?.role === 'host';
  $('worldbook-count').textContent = `${state.worldbook.entries.length} 条`;
  $('worldbook-storyline').value = state.worldbook.storyline || '';
  $('worldbook-storyline').disabled = !isHost;
  $('worldbook-save').classList.toggle('hidden', !isHost);
  $('worldbook-add').classList.toggle('hidden', !isHost);
  const list = $('worldbook-list');
  list.textContent = '';
  state.worldbook.entries.forEach((entry, index) => {
    const li = document.createElement('li');
    li.className = 'worldbook-entry';
    const head = document.createElement('div');
    head.className = 'worldbook-entry-head';
    const cat = document.createElement('span');
    cat.className = 'pill';
    cat.textContent = entry.category || '总纲';
    const layer = document.createElement('span');
    layer.className = `pill layer-${entry.layer || 'public'}`;
    layer.textContent = entry.layer === 'secret' ? 'GM 私藏' : entry.layer === 'known' ? 'PC 已知' : '公开';
    const keys = document.createElement('span');
    keys.className = 'block-note';
    keys.textContent = Array.isArray(entry.keys) ? entry.keys.join(' / ') : '';
    head.append(cat, layer, keys);
    const body = document.createElement(isHost ? 'textarea' : 'p');
    if (isHost) {
      body.className = 'worldbook-content-edit';
      body.rows = 3;
      body.value = entry.content || '';
      body.dataset.index = String(index);
    } else {
      body.textContent = entry.content || '';
    }
    li.appendChild(head);
    li.appendChild(body);
    if (isHost) {
      const del = document.createElement('button');
      del.className = 'btn tiny ghost danger';
      del.type = 'button';
      del.textContent = '删除';
      del.addEventListener('click', () => {
        state.worldbook.entries.splice(index, 1);
        openWorldbookPanel();
      });
      li.appendChild(del);
    }
    list.appendChild(li);
  });
  modal.classList.remove('hidden');
}

function closeWorldbookPanel() {
  $('worldbook-modal').classList.add('hidden');
}

// 房主保存世界书（条目数不得低于规范下限，由后端校验）。
function sendWorldbookSet() {
  const entries = [...$('worldbook-list').querySelectorAll('textarea[data-index]')].map((ta) => {
    const index = Number(ta.dataset.index);
    return { ...state.worldbook.entries[index], content: ta.value };
  });
  const storyline = $('worldbook-storyline').value;
  state.ws?.send(JSON.stringify({ type: 'worldbook.set', entries, storyline }));
  $('worldbook-save-status').textContent = '保存中…';
}

// ---------- 叙事预设：主 API 提示词预设，全员可改，实时生效 ----------

async function loadNarratorPresets() {
  try {
    const res = await fetch('/api/narrator-presets');
    if (!res.ok) return;
    const data = await res.json();
    state.narratorPresets = data.presets ?? [];
    renderPresetList();
  } catch {
    /* 静默 */
  }
}

function renderPresetList() {
  const list = $('preset-list');
  list.textContent = '';
  if (!state.narratorPresets.length) {
    const li = document.createElement('li');
    li.className = 'lobby-note';
    li.textContent = '暂无预设';
    list.appendChild(li);
    return;
  }
  for (const preset of state.narratorPresets) {
    const li = document.createElement('li');
    li.className = 'preset-item';
    const head = document.createElement('div');
    head.className = 'preset-head';
    const name = document.createElement('strong');
    name.textContent = preset.name;
    const meta = document.createElement('span');
    meta.className = 'block-note';
    const roleTag = { system: '系统', user: '用户', assistant: '助手' }[preset.role] ?? preset.role;
    meta.textContent = `${preset.builtin ? '内置' : '自定义'} · ${roleTag}`;
    const toggle = document.createElement('label');
    toggle.className = 'preset-toggle';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = preset.enabled;
    cb.addEventListener('change', () => saveNarratorPreset(preset.id, { enabled: cb.checked }));
    toggle.append(cb, document.createTextNode('启用'));
    head.append(name, meta, toggle);
    const area = document.createElement('textarea');
    area.className = 'preset-content';
    area.rows = preset.role === 'system' ? 10 : 4;
    area.value = preset.content || '';
    if (preset.builtin) {
      area.readOnly = true;
      area.title = '内置预设，内容固定不可编辑（可停用）';
    } else {
      area.addEventListener('change', () => saveNarratorPreset(preset.id, { content: area.value }));
    }
    li.appendChild(head);
    li.appendChild(area);
    if (!preset.builtin) {
      const del = document.createElement('button');
      del.className = 'btn tiny ghost danger';
      del.type = 'button';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        await fetch('/api/narrator-presets', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: preset.id }),
        });
        toast(`已删除预设 ${preset.name}`);
        await loadNarratorPresets();
      });
      li.appendChild(del);
    }
    list.appendChild(li);
  }
}

async function saveNarratorPreset(id, patch) {
  try {
    const res = await fetch('/api/narrator-presets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, ...patch }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast(err.error || '保存失败', true);
      return;
    }
    await loadNarratorPresets();
  } catch {
    toast('保存失败', true);
  }
}

function openPresetModal() {
  loadNarratorPresets();
  $('preset-modal').classList.remove('hidden');
}

function closePresetModal() {
  $('preset-modal').classList.add('hidden');
}

// ---------- 信息面板：角色属性（含他人）/ 人脉图 / 故事摘要（数据来自 snapshot）----------
let infoTab = 'roles';

function infoEmpty(text) {
  const p = document.createElement('p');
  p.className = 'room-list-empty';
  p.textContent = text;
  return p;
}

function infoAttrLabel(id) {
  const t = state.worldview?.attributes;
  if (Array.isArray(t)) {
    const def = t.find((a) => a.id === id);
    if (def?.label) return def.label;
  }
  return id;
}

// 属性模板：worldview 声明的维度定义，作为属性渲染的基准。
// 关键：前端以【模板】为准渲染全部维度，而非只渲染实体"已分配"的值——
// 玩家尚未分配属性时实体 attrs 只有 hp，若只渲染 attrs 会误显"只有 HP"。
function attrTemplateDefs() {
  const t = state.worldview?.attributes;
  return Array.isArray(t) ? t : [];
}

// 单个属性维度 cell：实体有值显示实际值，无值显示模板范围并灰显。
function attrCell(def, attrs) {
  const val = attrs?.[def.id];
  const cell = document.createElement('span');
  const has = val !== undefined && val !== null;
  cell.className = 'info-attr' + (has ? '' : ' dim');
  cell.textContent = has ? `${def.label} ${val}` : `${def.label} ${def.min}–${def.max}`;
  return cell;
}

function openInfoModal() {
  $('info-modal').classList.remove('hidden');
  switchInfoTab(infoTab, true);
}

function closeInfoModal() {
  $('info-modal').classList.add('hidden');
  if (infoGraph) { infoGraph.dispose(); infoGraph = null; }
}

function switchInfoTab(tab, force) {
  if (!force && tab === infoTab) return;
  infoTab = tab;
  for (const b of document.querySelectorAll('.info-tab')) {
    b.classList.toggle('active', b.dataset.infoTab === tab);
  }
  for (const id of ['roles', 'relations', 'story']) {
    $('info-' + id).classList.toggle('hidden', id !== tab);
  }
  if (infoTab !== 'relations' && infoGraph) { infoGraph.dispose(); infoGraph = null; }
  renderInfoPanel();
}

function renderInfoPanel() {
  if (infoTab === 'roles') renderInfoRoles();
  else if (infoTab === 'relations') renderInfoRelations();
  else renderInfoStory();
}

function renderInfoRoles() {
  const box = $('info-roles');
  box.textContent = '';
  const snap = state.snapshot;
  if (!snap) {
    box.appendChild(infoEmpty('尚未进入房间'));
    return;
  }
  for (const e of Object.values(snap.entities)) {
    const card = document.createElement('div');
    card.className = 'info-entity';
    const head = document.createElement('div');
    head.className = 'info-entity-head';
    const nm = document.createElement('strong');
    nm.textContent = e.id === state.me?.entityId ? `${e.name}（你）` : e.name;
    const kind = document.createElement('span');
    kind.className = 'block-note';
    kind.textContent = KIND_LABEL[e.kind] ?? e.kind;
    head.append(nm, kind);
    card.appendChild(head);

    const attrs = e.attrs ?? {};
    const grid = document.createElement('div');
    grid.className = 'info-attrs';
    if (typeof attrs.hp === 'number' || typeof attrs.maxHp === 'number') {
      const hp = document.createElement('span');
      hp.className = 'info-attr info-attr-hp';
      hp.textContent = `HP ${attrs.hp ?? 0}/${attrs.maxHp ?? '-'}`;
      grid.appendChild(hp);
    }
    // 以属性模板为基准渲染全部维度（未分配灰显），而非只渲染已分配值。
    const defs = attrTemplateDefs();
    const rendered = new Set();
    for (const def of defs) {
      grid.appendChild(attrCell(def, attrs));
      rendered.add(def.id);
    }
    // 模板未覆盖但实体已有的维度（额外自定义/历史）也补显。
    for (const k of Object.keys(attrs)) {
      if (k === 'hp' || k === 'maxHp' || rendered.has(k)) continue;
      const cell = document.createElement('span');
      cell.className = 'info-attr';
      cell.textContent = `${infoAttrLabel(k)} ${attrs[k]}`;
      grid.appendChild(cell);
    }
    if (!grid.children.length) grid.appendChild(infoEmpty('无属性'));
    card.appendChild(grid);

    const status = document.createElement('div');
    status.className = 'block-note';
    status.textContent = STATUS_LABEL[e.status] ?? e.status ?? '';
    if (e.status === 'dead') status.style.color = 'var(--danger)';
    if (e.status === 'incapacitated') status.style.color = 'var(--accent)';
    card.appendChild(status);
    box.appendChild(card);
  }
}

let infoGraph = null;

function createInfoGraph(container, snap, meId) {
  const graph = snap.relationshipGraph;
  const W = 600;
  const H = 460;
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => { const el = document.createElementNS(NS, tag); if (attrs) for (const k in attrs) el.setAttribute(k, attrs[k]); return el; };

  const nodes = graph.nodes.map((id) => {
    const e = snap.entities[id] ?? {};
    return { id, name: e.name ?? id, kind: e.kind ?? '', self: id === meId, x: 0, y: 0, vx: 0, vy: 0, fx: null, fy: null };
  });
  const idx = {};
  nodes.forEach((n, i) => { idx[n.id] = i; });
  const edges = graph.edges
    .map((ed) => ({ a: ed.a, b: ed.b, label: ed.label ?? '', strength: ed.strength ?? 0 }))
    .filter((e) => idx[e.a] != null && idx[e.b] != null);

  const R0 = 150;
  nodes.forEach((n, i) => { const a = (i / nodes.length) * Math.PI * 2; n.x = W / 2 + Math.cos(a) * R0; n.y = H / 2 + Math.sin(a) * R0; });

  const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, class: 'info-graph', preserveAspectRatio: 'xMidYMid meet' });
  const vp = mk('g');
  svg.appendChild(vp);
  const edgeLayer = mk('g');
  const nodeLayer = mk('g');
  vp.appendChild(edgeLayer);
  vp.appendChild(nodeLayer);

  const edgeEls = edges.map((e) => {
    const l = mk('line', { class: e.strength >= 3 ? 'info-edge strong' : 'info-edge' });
    edgeLayer.appendChild(l);
    const t = mk('text', { class: 'info-edge-label', 'text-anchor': 'middle' });
    t.textContent = e.label;
    edgeLayer.appendChild(t);
    return { l, t, e };
  });
  const nodeEls = nodes.map((n) => {
    const g = mk('g', { class: `info-node kind-${n.kind}${n.self ? ' self' : ''}` });
    const c = mk('circle', { r: n.self ? 22 : 16 });
    const t = mk('text', { class: 'info-node-label', 'text-anchor': 'middle' });
    t.textContent = n.name;
    g.append(c, t);
    nodeLayer.appendChild(g);
    return { g, c, t, n };
  });

  let s = 1;
  let tx = 0;
  let ty = 0;
  let alpha = 1;
  let raf = null;
  const applyT = () => vp.setAttribute('transform', `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(3)})`);
  const toView = (clientX, clientY) => { const r = svg.getBoundingClientRect(); return { ux: ((clientX - r.left) / r.width) * W, uy: ((clientY - r.top) / r.height) * H }; };
  const toWorld = (clientX, clientY) => { const { ux, uy } = toView(clientX, clientY); return { x: (ux - tx) / s, y: (uy - ty) / s }; };
  const zoomAt = (clientX, clientY, factor) => {
    const before = toWorld(clientX, clientY);
    const { ux, uy } = toView(clientX, clientY);
    s = Math.max(0.35, Math.min(4, s * factor));
    tx = ux - before.x * s;
    ty = uy - before.y * s;
    applyT();
  };
  const reheat = (v = 0.5) => { alpha = Math.max(alpha, v); if (!raf) raf = requestAnimationFrame(tick); };

  function tick() {
    const k = Math.sqrt((W * H) / Math.max(1, nodes.length)) * 0.6;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d = Math.sqrt(dx * dx + dy * dy) + 0.01;
        const f = ((k * k) / d) * alpha * 0.9;
        dx /= d; dy /= d;
        a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
    }
    for (const e of edges) {
      const a = nodes[idx[e.a]];
      const b = nodes[idx[e.b]];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      const d = Math.sqrt(dx * dx + dy * dy) + 0.01;
      const f = ((d * d) / k) * 0.04 * (0.6 + (e.strength || 1) * 0.2) * alpha;
      dx /= d; dy /= d;
      a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
    }
    for (const n of nodes) {
      if (n.fx != null) { n.x = n.fx; n.y = n.fy; n.vx = 0; n.vy = 0; continue; }
      n.vx += (W / 2 - n.x) * 0.012 * alpha + (Math.random() - 0.5) * 0.12;
      n.vy += (H / 2 - n.y) * 0.012 * alpha + (Math.random() - 0.5) * 0.12;
      n.vx *= 0.86; n.vy *= 0.86;
      n.x = Math.max(26, Math.min(W - 26, n.x + n.vx));
      n.y = Math.max(26, Math.min(H - 30, n.y + n.vy));
    }
    for (const { l, t, e } of edgeEls) {
      const a = nodes[idx[e.a]];
      const b = nodes[idx[e.b]];
      l.setAttribute('x1', a.x.toFixed(1)); l.setAttribute('y1', a.y.toFixed(1));
      l.setAttribute('x2', b.x.toFixed(1)); l.setAttribute('y2', b.y.toFixed(1));
      t.setAttribute('x', ((a.x + b.x) / 2).toFixed(1)); t.setAttribute('y', ((a.y + b.y) / 2 - 3).toFixed(1));
    }
    for (const { c, t, n } of nodeEls) {
      const cr = n.self ? 22 : 16;
      c.setAttribute('cx', n.x.toFixed(1)); c.setAttribute('cy', n.y.toFixed(1));
      t.setAttribute('x', n.x.toFixed(1)); t.setAttribute('y', (n.y + cr + 13).toFixed(1));
    }
    alpha *= 0.97;
    if (alpha < 0.02) alpha = 0.02; // 维持极慢漂浮（记忆海感）
    raf = requestAnimationFrame(tick);
  }

  const pointers = new Map();
  let mode = null;
  let dragNode = null;
  let panStart = null;
  let pinchStart = null;

  const nearestNode = (clientX, clientY) => {
    const p = toWorld(clientX, clientY);
    let best = null;
    let bd = 30 * 30;
    for (const n of nodes) { const dx = n.x - p.x; const dy = n.y - p.y; const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = n; } }
    return best;
  };

  svg.addEventListener('pointerdown', (ev) => {
    svg.setPointerCapture?.(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 2) {
      const pts = [...pointers.values()];
      pinchStart = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), cx: (pts[0].x + pts[1].x) / 2, cy: (pts[0].y + pts[1].y) / 2, s };
      mode = 'pinch';
      if (dragNode) { dragNode.fx = null; dragNode.fy = null; dragNode = null; }
      return;
    }
    const node = nearestNode(ev.clientX, ev.clientY);
    if (node) {
      mode = 'node';
      dragNode = node;
      const w = toWorld(ev.clientX, ev.clientY);
      node.fx = w.x; node.fy = w.y;
      svg.classList.add('grabbing');
      reheat(0.6);
    } else {
      mode = 'pan';
      panStart = { x: ev.clientX, y: ev.clientY, tx, ty };
      svg.classList.add('grabbing');
    }
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!pointers.has(ev.pointerId)) return;
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (mode === 'pinch' && pointers.size === 2) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const cx = (pts[0].x + pts[1].x) / 2;
      const cy = (pts[0].y + pts[1].y) / 2;
      const factor = dist / (pinchStart.dist || dist);
      const before = toWorld(pinchStart.cx, pinchStart.cy);
      s = Math.max(0.35, Math.min(4, pinchStart.s * factor));
      const c0 = toView(cx, cy);
      tx = c0.ux - before.x * s; ty = c0.uy - before.y * s;
      applyT();
      return;
    }
    if (mode === 'node' && dragNode) {
      const w = toWorld(ev.clientX, ev.clientY);
      dragNode.fx = w.x; dragNode.fy = w.y;
      reheat(0.5);
    } else if (mode === 'pan' && panStart) {
      const r = svg.getBoundingClientRect();
      tx = panStart.tx + ((ev.clientX - panStart.x) / r.width) * W;
      ty = panStart.ty + ((ev.clientY - panStart.y) / r.height) * H;
      applyT();
    }
  });
  const endPointer = (ev) => {
    pointers.delete(ev.pointerId);
    if (mode === 'node' && dragNode) { dragNode.fx = null; dragNode.fy = null; dragNode = null; reheat(0.3); }
    if (mode === 'pinch' && pointers.size < 2) mode = pointers.size === 1 ? 'pan' : null;
    if (pointers.size === 0) { mode = null; panStart = null; pinchStart = null; svg.classList.remove('grabbing'); }
  };
  svg.addEventListener('pointerup', endPointer);
  svg.addEventListener('pointercancel', endPointer);
  svg.addEventListener('wheel', (ev) => { ev.preventDefault(); zoomAt(ev.clientX, ev.clientY, ev.deltaY < 0 ? 1.12 : 0.89); }, { passive: false });

  function fit() {
    if (!nodes.length) return;
    let minX = 1e9; let minY = 1e9; let maxX = -1e9; let maxY = -1e9;
    for (const n of nodes) { minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); maxX = Math.max(maxX, n.x); maxY = Math.max(maxY, n.y); }
    const pad = 48;
    s = Math.max(0.35, Math.min(2.2, Math.min(W / (maxX - minX + pad * 2), H / (maxY - minY + pad * 2))));
    tx = W / 2 - ((minX + maxX) / 2) * s;
    ty = H / 2 - ((minY + maxY) / 2) * s;
    applyT();
  }

  const wrap = document.createElement('div');
  wrap.className = 'info-graph-wrap';
  const toolbar = document.createElement('div');
  toolbar.className = 'info-graph-toolbar';
  const btn = (label, fn, title) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn tiny ghost'; b.textContent = label; if (title) b.title = title; b.addEventListener('click', fn); toolbar.appendChild(b); };
  btn('放大', () => { const r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25); }, '放大关系图');
  btn('缩小', () => { const r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 0.8); }, '缩小关系图');
  btn('适应', fit, '缩放至全部可见');
  btn('复位', () => { s = 1; tx = 0; ty = 0; applyT(); }, '还原缩放');
  const fsBtn = document.createElement('button');
  fsBtn.type = 'button';
  fsBtn.className = 'btn tiny ghost';
  fsBtn.textContent = '全屏';
  fsBtn.title = '全屏查看关系网';
  fsBtn.addEventListener('click', () => {
    const on = wrap.classList.toggle('fullscreen');
    fsBtn.textContent = on ? '退出全屏' : '全屏';
    requestAnimationFrame(fit);
  });
  toolbar.appendChild(fsBtn);
  wrap.append(toolbar, svg);
  container.appendChild(wrap);
  applyT();
  raf = requestAnimationFrame(tick);

  return {
    dispose() { if (raf) cancelAnimationFrame(raf); raf = null; container.textContent = ''; },
  };
}

function renderInfoRelations() {
  const box = $('info-relations');
  if (infoGraph) { infoGraph.dispose(); infoGraph = null; }
  box.textContent = '';
  const snap = state.snapshot;
  const graph = snap?.relationshipGraph;
  if (!graph || !graph.nodes || !graph.nodes.length) {
    box.appendChild(infoEmpty('暂无人脉数据（角色共同出场后生成）'));
    return;
  }
  infoGraph = createInfoGraph(box, snap, state.me?.entityId);
}

function renderInfoStory() {
  const box = $('info-story');
  box.textContent = '';
  const s = state.snapshot?.storySummary;
  if (!s?.text) {
    box.appendChild(infoEmpty('故事才刚刚开始，暂无摘要。'));
    return;
  }
  const p = document.createElement('p');
  p.className = 'info-story-text';
  p.textContent = s.text;
  box.appendChild(p);
}

function attrCost(def, value) {
  return def.cost === 'curve' ? 0 : value - def.min;
}

function spentPoints(attrs, defs) {
  let spent = 0;
  for (const def of defs) spent += attrCost(def, attrs[def.id] ?? def.min);
  return spent;
}

function setAttrStatus(mode) {
  const status = $('attr-status');
  const template = $('attr-template');
  if (mode === 'generating') {
    template.classList.add('hidden');
    status.classList.remove('hidden');
    status.className = 'lobby-note generating';
    status.textContent = '全员已准备，AI 正在依据世界书生成专属属性模板…（通常需十几到几十秒，请稍候）';
  } else if (mode === 'none') {
    template.classList.add('hidden');
    status.classList.remove('hidden');
    status.className = 'lobby-note';
    status.textContent = '等待世界观卡';
  } else {
    status.classList.add('hidden');
    template.classList.remove('hidden');
  }
}

function renderAttrTemplate() {
  const w = state.worldview;
  const attrs = w?.attributes;
  if (!w || !w.name) return setAttrStatus('none');
  if (!attrs || !attrs.length) return setAttrStatus('generating');
  setAttrStatus('ready');
  const sourceLabel = { llm: 'AI 生成', preset: '预设', default: '规则降级' }[state.attrSource] || '';
  $('attr-budget').textContent = `购点预算：${w.attributePoints ?? '-'} 点${sourceLabel ? `（${sourceLabel}）` : ''}`;
  const list = $('attr-list');
  list.textContent = '';
  for (const def of attrs) {
    const li = document.createElement('li');
    li.textContent = `${def.label}（${def.id}）：${def.min}..${def.max}`;
    list.appendChild(li);
  }
  renderRolePanel();
}

function renderRolePanel() {
  const panel = $('role-attr-panel');
  const w = state.worldview;
  const defs = w?.attributes;
  const canEdit = ['creating', 'ready'].includes(state.phase) && defs?.length;
  const personality = $('role-personality');
  const appearance = $('role-appearance');
  $('role-save').disabled = !canEdit;
  personality.disabled = !canEdit;
  appearance.disabled = !canEdit;
  if (!canEdit) {
    panel.textContent = '';
    $('role-status').textContent = defs?.length ? '' : '属性模板未就绪，暂不能创建角色';
    return;
  }
  if (!state.attrReady || Object.keys(state.roleAttrs).length !== defs.length) {
    state.roleAttrs = {};
    for (const def of defs) state.roleAttrs[def.id] = def.min;
    state.attrReady = true;
  }
  panel.textContent = '';
  for (const def of defs) {
    const row = document.createElement('div');
    row.className = 'attr-row';
    const label = document.createElement('span');
    label.className = 'attr-label';
    label.textContent = def.label;
    const minus = document.createElement('button');
    minus.className = 'btn tiny';
    minus.type = 'button';
    minus.textContent = '−';
    const value = document.createElement('span');
    value.className = 'attr-value';
    value.textContent = String(state.roleAttrs[def.id]);
    const plus = document.createElement('button');
    plus.className = 'btn tiny';
    plus.type = 'button';
    plus.textContent = '+';
    row.append(label, minus, value, plus);
    minus.addEventListener('click', () => stepAttr(def, -1, value));
    plus.addEventListener('click', () => stepAttr(def, 1, value));
    panel.appendChild(row);
  }
  updateRoleStatus();
}

function stepAttr(def, delta, valueEl) {
  const budget = state.worldview.attributePoints ?? 0;
  const defs = state.worldview.attributes;
  const current = state.roleAttrs[def.id];
  const next = Math.min(def.max, Math.max(def.min, current + delta));
  if (next === current) return;
  if (spentPoints({ ...state.roleAttrs, [def.id]: next }, defs) > budget) {
    toast(`超出预算（${budget} 点）`, true);
    return;
  }
  state.roleAttrs[def.id] = next;
  valueEl.textContent = String(next);
  updateRoleStatus();
}

function updateRoleStatus() {
  const defs = state.worldview?.attributes || [];
  const budget = state.worldview?.attributePoints ?? 0;
  const spent = spentPoints(state.roleAttrs, defs);
  $('role-status').textContent = `已分配 ${spent}/${budget} 点（剩余 ${budget - spent}）`;
}

function renderLobbyMembers() {
  const list = $('lobby-members');
  list.textContent = '';
  const members = state.lobbyMembers || [];
  if (!members.length) {
    const li = document.createElement('li');
    li.className = 'lobby-note';
    li.textContent = '暂无在线玩家';
    list.appendChild(li);
    return;
  }
  for (const member of members) {
    const li = document.createElement('li');
    li.className = 'lobby-member';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = member.name + (member.entityId === state.me?.entityId ? '（你）' : '');
    const role = document.createElement('span');
    role.className = 'kind';
    role.textContent = member.role === 'host' ? '房主' : '玩家';
    const status = document.createElement('span');
    status.className = 'pill';
    status.textContent = member.created
      ? member.ready
        ? (state.phase === 'worldbook' ? '已准备' : '已就绪')
        : '已创建'
      : (state.phase === 'worldbook' ? '未准备' : '未创建');
    li.append(name, role, status);
    list.appendChild(li);
  }
}

function renderPhaseActions() {
  const box = $('phase-actions');
  box.textContent = '';
  const isHost = state.me?.role === 'host';
  const me = state.lobbyMembers.find((member) => member.entityId === state.me?.entityId);
  const phase = state.phase;

  function button(label, type, tone) {
    const btn = document.createElement('button');
    btn.className = `btn ${tone || ''}`;
    btn.type = 'button';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      state.ws?.send(JSON.stringify({ type }));
    });
    box.appendChild(btn);
  }

  // 世界书阶段：全员「准备」→ 全员就绪后 AI 依世界书生成属性。
  if (phase === 'worldbook') {
    const members = state.lobbyMembers || [];
    const realPlayers = members.filter((m) => !m.ai);
    const readyCount = members.filter((m) => m.ready).length;
    const tip = document.createElement('div');
    tip.className = 'lobby-tip';
    const strong = document.createElement('strong');
    strong.textContent = '第 2 步 · 世界书已生成';
    const line = document.createElement('span');
    line.textContent = '请每位玩家点击下方「准备」。全员就绪后，AI 会自动依据世界书生成专属属性模板，然后进入「捏角色」。';
    tip.append(strong, line);
    box.appendChild(tip);
    const note = document.createElement('span');
    note.className = 'lobby-note';
    note.textContent = `已准备 ${readyCount}/${members.length} 人`;
    box.appendChild(note);
    if (me?.ready) {
      const ok = document.createElement('span');
      ok.className = 'lobby-note ok';
      const waiting = realPlayers.filter((m) => !m.ready).length;
      ok.textContent = waiting > 0 ? `你已准备，等待 ${waiting} 位玩家点「准备」…` : '全员已准备，AI 正在生成属性模板…';
      box.appendChild(ok);
    } else {
      const btn = document.createElement('button');
      btn.className = 'btn primary';
      btn.type = 'button';
      btn.textContent = '准备（进入捏角色）';
      btn.addEventListener('click', () => {
        state.ws?.send(JSON.stringify({ type: 'member.prepare' }));
      });
      box.appendChild(btn);
    }
    return;
  }

  if (phase === 'ended' && isHost) {
    button('重新开局', 'game.restart', 'primary');
    return;
  }
  if (phase === 'playing' && isHost) {
    button('结束游戏', 'game.end', 'ghost');
    return;
  }
  if ((phase === 'ready' || phase === 'creating') && isHost && me?.created) {
    button('开始游戏', 'game.start', 'primary');
  }
  if (!isHost && (phase === 'creating' || phase === 'ready')) {
    const note = document.createElement('span');
    note.className = 'lobby-note';
    note.textContent = me?.created ? '已创建角色，等待房主开局' : '请先创建角色';
    box.appendChild(note);
  }
}

function applySnapshot(snapshot, turn, advanceSeq = true) {
  if (!snapshot) return;
  state.snapshot = snapshot;
  if (advanceSeq) setSeq(Math.max(state.seq, snapshot.seq));
  renderEntities(snapshot);
  renderMap(snapshot);
  renderMode(snapshot);
  if (turn) renderTurn(turn);
  // 面板打开时随快照实时刷新
  if (!$('info-modal').classList.contains('hidden')) renderInfoPanel();
}

function renderMode(snapshot) {
  const turnMode = snapshot.mode === 'turn';
  $('mode-label').textContent = turnMode ? '回合模式' : '自由模式';
  $('turn-label').classList.toggle('hidden', !turnMode);
}

function renderTurn(turn) {
  const el = $('turn-label');
  if (!turn || !state.snapshot || state.snapshot.mode !== 'turn') {
    el.classList.add('hidden');
    return;
  }
  const actor = state.snapshot.entities[turn.actorId];
  const mine = turn.actorId === state.me?.entityId;
  el.textContent = `第 ${turn.round} 轮 · ${mine ? '轮到你了' : `等待 ${actor?.name ?? '其他玩家'}`}`;
  el.classList.remove('hidden');
  el.style.color = mine ? 'var(--accent)' : '';
}

function renderEntities(snapshot) {
  const list = $('entity-list');
  list.textContent = '';
  const entities = Object.values(snapshot.entities);
  const regionName = (id) => snapshot.regions[id]?.name ?? id;

  for (const entity of entities) {
    const li = document.createElement('li');

    // 角色头像（DOC-16）：attrs.portrait 有地址就显示，空则跳过（attrs 随快照下发，零协议改动）。
    const portrait = String(entity.attrs?.portrait ?? '').trim();
    if (portrait) {
      const avatar = document.createElement('img');
      avatar.className = 'entity-avatar';
      avatar.alt = entity.name;
      avatar.loading = 'lazy';
      avatar.onerror = () => avatar.remove();
      avatar.src = portrait;
      li.appendChild(avatar);
    }

    const head = document.createElement('div');
    head.className = 'entity-head';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = entity.id === state.me?.entityId ? `${entity.name}（你）` : entity.name;
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.textContent = KIND_LABEL[entity.kind] ?? entity.kind;
    head.append(name, kind);

    const meta = document.createElement('div');
    meta.className = 'entity-meta';
    const region = document.createElement('span');
    region.textContent = regionName(entity.regionId);
    const status = document.createElement('span');
    status.textContent = STATUS_LABEL[entity.status] ?? entity.status;
    if (entity.status === 'dead') status.style.color = 'var(--danger)';
    if (entity.status === 'incapacitated') status.style.color = 'var(--accent)';
    meta.append(region, status);

    li.append(head, meta);

    const hp = entity.attrs?.hp;
    const maxHp = entity.attrs?.maxHp;
    if (typeof hp === 'number' && typeof maxHp === 'number') {
      const track = document.createElement('div');
      track.className = 'hp-track';
      const fill = document.createElement('div');
      fill.className = `hp-fill${hp / maxHp <= 0.3 ? ' low' : ''}`;
      fill.style.width = `${Math.max(0, Math.min(100, (hp / maxHp) * 100))}%`;
      track.appendChild(fill);
      li.appendChild(track);
    }

    // 左栏紧凑属性行（PC 宽屏可见）：按属性模板渲染，未分配灰显。
    // 让在场角色一眼看到完整属性（此前只显示 HP 条，玩家未分配时误以为"只有 HP"）。
    const attrDefs = attrTemplateDefs();
    if (attrDefs.length) {
      const attrRow = document.createElement('div');
      attrRow.className = 'entity-attrs';
      for (const def of attrDefs) {
        const val = entity.attrs?.[def.id];
        const chip = document.createElement('span');
        const has = val !== undefined && val !== null;
        chip.className = 'entity-attr' + (has ? '' : ' dim');
        chip.textContent = has ? `${def.label}${val}` : `${def.label}—`;
        chip.title = has ? `${def.label} ${val}` : `${def.label} 未分配（模板 ${def.min}–${def.max}）`;
        attrRow.appendChild(chip);
      }
      li.appendChild(attrRow);
    }

    list.appendChild(li);
  }

  // 目标下拉：只列同区域实体
  const select = $('action-target');
  const previous = select.value;
  const myRegion = state.me ? snapshot.entities[state.me.entityId]?.regionId : null;
  select.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '无目标';
  select.appendChild(none);
  for (const entity of entities) {
    if (entity.id === state.me?.entityId) continue;
    if (myRegion && entity.regionId !== myRegion) continue;
    const option = document.createElement('option');
    option.value = entity.id;
    option.textContent = `${entity.name}（${STATUS_LABEL[entity.status] ?? entity.status}）`;
    select.appendChild(option);
  }
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
}

function renderMap(snapshot) {
  const canvas = $('map');
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 280;
  const height = Math.round((width / 280) * 200);
  if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
    canvas.width = width * dpr;
    canvas.height = height * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const scale = width / 280;
  const myRegion = state.me ? snapshot.entities[state.me.entityId]?.regionId : null;
  const regions = snapshot.regions;
  // DOC-19 地图迷雾：只显示当前区域 + 其直接相连区域（未探索的远处区域不显示，随探索逐步解锁）。
  const visible = new Set();
  if (myRegion && regions[myRegion]) {
    visible.add(myRegion);
    for (const t of regions[myRegion].connectsTo ?? []) visible.add(t);
  } else {
    for (const id of Object.keys(regions)) visible.add(id);
  }
  const regionList = Object.values(regions).filter((r) => visible.has(r.id));
  // DOC-19 布局：按 BFS 深度垂直分层（锚点=当前区域在最上），不再用硬编码 MAP_LAYOUT/圆形 fallback。
  const layout = computeMapLayout(regions, myRegion ?? Object.keys(regions)[0]);
  const coords = new Map([...layout].map(([id, p]) => [id, { x: p.x * scale, y: p.y * (height / 200) }]));

  ctx.lineWidth = 1;
  ctx.strokeStyle = '#2b3745';
  for (const region of regionList) {
    for (const target of region.connectsTo ?? []) {
      if (!visible.has(target) || !coords.has(target) || target < region.id) continue;
      const a = coords.get(region.id);
      const b = coords.get(target);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  for (const region of regionList) {
    const point = coords.get(region.id);
    const active = region.id === myRegion;

    ctx.beginPath();
    ctx.arc(point.x, point.y, 6 * scale, 0, Math.PI * 2);
    ctx.fillStyle = active ? '#d9a05b' : '#334150';
    ctx.fill();
    if (active) {
      ctx.strokeStyle = 'rgba(217, 160, 91, 0.35)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 12 * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  const label = (text, x, y, color, size) => {
    ctx.font = `${size * scale}px "Microsoft YaHei", sans-serif`;
    const width = ctx.measureText(text).width;
    ctx.fillStyle = '#0b0f14';
    ctx.fillRect(x - width / 2 - 3, y - 7 * scale, width + 6, 14 * scale);
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
  };

  for (const region of regionList) {
    const point = coords.get(region.id);
    const active = region.id === myRegion;
    label(region.name, point.x, point.y - 17 * scale, active ? '#e6c79a' : '#93a0b1', 11);
  }

  $('region-name').textContent = myRegion ? regions[myRegion]?.name ?? myRegion : '-';
}

// 位置标记（TASK-03）：叙事 AI 在叙事里输出 [位置]<区域id>，服务端已确定性结算位置，
// 前端据此更新地图当前区域。区域必须存在、且与当前所在相邻或就是当前所在——防止 AI 标记把地图瞬移到远区。
function consumePositionMarker(raw, snapshot) {
  const source = String(raw ?? '');
  const matches = [...source.matchAll(POSITION_MARKER)];
  if (!matches.length) return { text: source, regionId: null };
  const me = state.me && snapshot ? snapshot.entities[state.me.entityId] : null;
  let regionId = null;
  if (me) {
    const from = snapshot.regions?.[me.regionId];
    for (const match of matches) {
      const rawId = match[1].trim();
      const region =
        snapshot.regions?.[rawId] ??
        Object.values(snapshot.regions ?? {}).find((item) => item.name === rawId);
      if (!region) continue;
      if (from && region.id !== from.id && !(from.connectsTo ?? []).includes(region.id)) continue;
      regionId = region.id;
    }
    if (regionId && regionId !== me.regionId) {
      me.regionId = regionId;
      renderMap(snapshot);
    }
  }
  return { text: source.replace(POSITION_MARKER, ''), regionId };
}

function regionLabel(event) {
  if (event.regionId && state.snapshot?.regions?.[event.regionId]) {
    return state.snapshot.regions[event.regionId].name;
  }
  return event.regionId ?? '';
}

function metaText(event) {
  const parts = [];
  if (event.seq) parts.push(`#${event.seq}`);
  if (event.beat) parts.push(`beat ${event.beat}`);
  const region = regionLabel(event);
  if (region) parts.push(region);
  if (event.cause?.mode === 'rules-only') parts.push('规则裁决');
  return parts.join(' · ');
}

// ---------- DOC-16 关键词图片：命中关键词可点击查看立绘 ----------

// 前端图片地址二次校验：仅 http/https 与站点内相对路径；拒绝 javascript:/data:/协议相对。
function safeArtUrl(value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v.slice(0, 512);
  if (v.startsWith('/') && !v.startsWith('//')) return v.slice(0, 512);
  if (/^[\w.-][\w./-]*$/.test(v) && !v.includes('//') && v.length <= 200) return v;
  return '';
}

// 关键词图片索引：关键词 -> { key, image, label }；长关键词优先（防短词抢占）。
// 按下发快照缓存，避免每条叙事都重建索引。
let artCache = { arts: null, list: [] };
function artIndex() {
  const arts = state.worldview?.art;
  if (arts === artCache.arts) return artCache.list;
  const map = new Map();
  for (const art of Array.isArray(arts) ? arts : []) {
    const image = safeArtUrl(art?.image);
    if (!image || !Array.isArray(art?.keys)) continue;
    for (const rawKey of art.keys) {
      const key = String(rawKey).trim();
      if (key.length < 2) continue; // 单字通用词易误命中
      const cur = map.get(key);
      if (!cur || key.length > cur.key.length) map.set(key, { key, image, label: art.label || key });
    }
  }
  artCache = { arts, list: [...map.values()].sort((a, b) => b.key.length - a.key.length) };
  return artCache.list;
}

// 把文本里命中的关键词包成可点击 span（纯 DOM 分段，绝不 innerHTML）。
function paintKeywords(el, text, maxSeg = 40) {
  const arts = artIndex();
  if (!arts.length) {
    el.textContent = text;
    return;
  }
  const parts = [];
  let rest = String(text);
  while (rest && parts.length < maxSeg) {
    let hit = null;
    for (const art of arts) {
      const at = rest.indexOf(art.key);
      if (at >= 0 && (hit === null || at < hit.at)) hit = { at, art };
    }
    if (!hit) {
      parts.push({ text: rest });
      break;
    }
    if (hit.at > 0) parts.push({ text: rest.slice(0, hit.at) });
    parts.push({ key: hit.art.key, art: hit.art });
    rest = rest.slice(hit.at + hit.art.key.length);
  }
  if (rest && parts.length >= maxSeg) parts.push({ text: rest });
  el.textContent = '';
  for (const part of parts) {
    if (part.key) {
      const span = document.createElement('span');
      span.className = 'keyword';
      span.textContent = part.key;
      span.dataset.artImage = part.art.image;
      span.dataset.artLabel = part.art.label;
      span.title = '点击查看立绘';
      span.addEventListener('click', () => openArt(span));
      el.appendChild(span);
    } else {
      el.appendChild(document.createTextNode(part.text));
    }
  }
}

function openArt(from) {
  const modal = $('art-modal');
  const img = $('art-img');
  const note = $('art-note');
  if (!modal || !img) return;
  const image = String(from?.dataset?.artImage ?? '');
  $('art-title').textContent = from?.dataset?.artLabel ?? '图片';
  note.textContent = '';
  if (!image) {
    img.hidden = true;
    img.removeAttribute('src');
    note.textContent = '暂无图片（该关键词尚未配置图片地址）';
    modal.classList.remove('hidden');
    return;
  }
  img.hidden = false;
  img.onerror = () => {
    img.hidden = true;
    note.textContent = `图片加载失败：${image}`;
  };
  img.src = image;
  modal.classList.remove('hidden');
}

function closeArt() {
  $('art-modal')?.classList.add('hidden');
  $('art-img')?.removeAttribute('src');
}

// ---------- TASK-02 公共叙事流式（AI 酒馆 · 打字机感） ----------
// 服务端是"一次仲裁拿整段 narration"（免费模型/网关单响应），无 token 流式；
// 用前端渐进揭示实现流式观感，零服务端改动、稳健、立即生效。
// 仅在"新到事件"（seq>streamThreshold）且非系统、非空叙事时启用；重放历史直接全文。
function nearBottom(el) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}

// 逐字/逐段揭示 fullText 到 textEl，完成后统一套关键词高亮 + 状态栏（与 TASK-01 同路径）。
// 点击叙事内容立即完成（跳过等待）；速度按文本长度自适应（约 2.2~3.6s，越长每帧越多字）。
function streamNarration(textEl, fullText, opts = {}) {
  const container = opts.container || null;
  const onDone = opts.onDone || null;
  const text = String(fullText ?? '');
  if (!text) {
    textEl.textContent = text;
    onDone && onDone();
    return;
  }

  const node = document.createTextNode('');
  textEl.appendChild(node);

  let revealed = 0;
  let rafId = 0;
  let finished = false;
  const duration = Math.min(3600, Math.max(2200, text.length * 9));
  const frames = Math.max(24, Math.round(duration / 16));
  const chunk = Math.max(1, Math.ceil(text.length / frames));

  const finish = () => {
    if (finished) return;
    finished = true;
    if (rafId) cancelAnimationFrame(rafId);
    textEl.removeEventListener('click', finish);
    // 揭示完成后套关键词高亮（纯 DOM，与 TASK-01 一致）；条目若已被裁剪出流，则只补状态栏。
    if (textEl.isConnected) paintKeywords(textEl, text);
    onDone && onDone();
  };

  const step = () => {
    revealed += chunk;
    if (revealed >= text.length) {
      node.textContent = text;
      finish();
      return;
    }
    node.textContent = text.slice(0, revealed);
    // 跟随到底时随文字增长自动滚动，保持打字机在视野内。
    if (container && container.isConnected && nearBottom(container)) {
      container.scrollTop = container.scrollHeight;
    }
    rafId = requestAnimationFrame(step);
  };

  textEl.addEventListener('click', finish);
  rafId = requestAnimationFrame(step);
}

// 判断事件是否为"可流式的公共叙事"：非系统事件、且带非空叙事文本。
function streamableEvent(event) {
  if (event.type === 'member_joined' || event.type === 'region.move' || event.type === 'world.emerged') return false;
  return Boolean(String(event.narration?.text ?? '').trim());
}

// 状态栏（TASK-01）：在叙事文本之后追加 DOM 状态条。
function appendStatusBar(entry, parsed) {
  if (parsed.tokens.length && window.PrismStatusBar) {
    const bar = window.PrismStatusBar.buildStatusBar(parsed.tokens);
    if (bar) entry.appendChild(bar);
  }
}

function buildEntry(event, opts = {}) {
  const entry = document.createElement('div');
  const isSystem = event.type === 'member_joined' || event.type === 'region.move' || event.type === 'world.emerged';
  entry.className = `entry ${isSystem ? 'system' : 'public'}`;

  const raw = String(event.narration?.text ?? event.type);
  // 位置标记（TASK-03）：先抽出 [位置]<区域id> 并据此更新地图，正文再走状态标记与关键词高亮。
  const position = consumePositionMarker(raw, state.snapshot);
  // 状态栏（TASK-01）：先抽出 [血量]120/200 这类紧凑状态标记，正文再走关键词高亮，
  // 两者互不干扰（标记已在 parse 阶段移除，paintKeywords 不可能把它当关键词包 span）。
  const parsed = window.PrismStatusBar
    ? window.PrismStatusBar.parseStatusTokens(position.text)
    : { text: position.text, tokens: [] };

  const text = document.createElement('p');
  text.className = 'text';
  entry.appendChild(text);

  // TASK-02 流式：新到公共叙事先逐字揭示，完成后套关键词高亮 + 状态栏；否则直接渲染。
  const shouldStream = Boolean(opts.stream) && !isSystem && Boolean(parsed.text);
  if (shouldStream) {
    streamNarration(text, parsed.text, {
      container: opts.container,
      onDone: () => appendStatusBar(entry, parsed),
    });
  } else {
    paintKeywords(text, parsed.text);
    appendStatusBar(entry, parsed);
  }

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = metaText(event);
  entry.appendChild(meta);
  return entry;
}

function buildPrivateEntry(event) {
  const entry = buildEntry(event, { stream: false, container: $('private-stream') });
  entry.className = 'entry';
  const meta = entry.querySelector('.meta');
  const tag = document.createElement('span');
  tag.textContent = '仅你可见';
  meta.prepend(tag);
  meta.insertBefore(document.createTextNode(' · '), tag.nextSibling);
  return entry;
}

function isPrivateAudience(event) {
  const kind = event.audience?.kind;
  return kind === 'entities' || kind === 'secret';
}

function onEvent(message) {
  if (!message || typeof message.seq !== 'number') return;
  if (message.seq <= state.seq) return; // 去重：重放的旧事件直接跳过
  setSeq(message.seq);
  const event = message.event ?? {};
  if (isPrivateAudience(event)) {
    privateQueue.push(buildPrivateEntry(event));
    const empty = $('private-stream').querySelector('.private-empty');
    if (empty) empty.remove();
    return;
  }
  if (event.type === 'action_resolved' && event.cause?.mode === 'model') {
    setBadge('degraded-badge', '', false);
  }
  // TASK-02：新到事件（seq>streamThreshold）且可流式 → 流式揭示；重放历史直接全文。
  const stream = state.streamThreshold >= 0 && message.seq > state.streamThreshold && streamableEvent(event);
  publicQueue.push(buildEntry(event, { stream, container: $('stream') }));
  trimStream($('stream'));
}

function trimStream(container) {
  while (container.children.length > 200) container.firstElementChild.remove();
}

// ------- 手势 -------

$('join-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('join-name').value.trim();
  const roomId = $('join-room').value.trim() || 'r_tavern';
  const token = $('join-token').value.trim();
  if (!name) return;
  saveSession({ name, roomId, token });
  state.roomId = roomId;
  state.seq = storedSeq(roomId);
  $('join-error').textContent = '';
  $('join-screen').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('room-id').textContent = roomId;
  connect();
});

$('action-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!state.me || state.ws?.readyState !== WebSocket.OPEN) {
    toast('尚未连接', true);
    return;
  }
  const intent = $('action-intent').value.trim();
  if (!intent) return;
  const targetId = $('action-target').value;
  const actionId = `ac_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const snapshot = state.snapshot;
  const myRegion = snapshot?.entities?.[state.me.entityId]?.regionId;
  const payload = {
    type: 'action.submit',
    actionId,
    actorId: state.me.entityId,
    regionId: myRegion,
    kind: $('action-kind').value,
    targets: targetId ? [{ entityId: targetId, distance: 'same_region' }] : [],
    intent,
  };
  state.ws.send(JSON.stringify(payload));
  state.pending.add(actionId);
  $('action-intent').value = '';
  const kindSelect = $('action-kind');
  toast(`${KIND_ACTION_LABEL[kindSelect.value] ?? '动作'}已提交，等待合并裁决`);
});

// ------- 角色卡导入（M6） -------

function bytesToBase64(bytes) {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function setCard(card) {
  state.card = card;
  saveSession({ card: card || null });
  renderCardPreview();
}

function renderCardPreview() {
  const card = state.card;
  const drop = $('card-drop');
  const preview = $('card-preview');
  if (!card) {
    drop.classList.remove('hidden');
    preview.classList.add('hidden');
    return;
  }
  drop.classList.add('hidden');
  preview.classList.remove('hidden');
  $('card-name').textContent = card.name || '无名者';
  $('card-spec').textContent = card.spec === 'v3' ? 'V3' : card.spec === 'v2' ? 'V2' : 'V1';
  $('card-desc').textContent = card.description || card.systemPrompt || '';
  $('card-personality').textContent = card.personality ? `性格：${card.personality}` : '';
  $('card-worldbook').textContent = card.worldbook?.length ? `世界书 ${card.worldbook.length} 条` : '';
}

async function parseCardFile(file) {
  const isJson = /\.json$/i.test(file.name);
  const isText = /\.(json|txt)$/i.test(file.name);
  let payload;
  if (isJson) {
    let text;
    try {
      text = await file.text();
    } catch {
      throw new Error('读取文件失败');
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('JSON 解析失败');
    }
    payload = { json };
  } else {
    const buffer = await file.arrayBuffer();
    payload = { dataBase64: bytesToBase64(new Uint8Array(buffer)), filename: file.name };
  }
  const res = await fetch('/api/cards/parse', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || '角色卡解析失败');
  return data;
}

async function importCardFile(file) {
  const drop = $('card-drop');
  drop.classList.add('loading');
  try {
    const card = await parseCardFile(file);
    setCard(card);
    toast(`角色卡「${card.name || '无名者'}」已载入`);
  } catch (error) {
    toast(error.message || '角色卡解析失败', true);
  } finally {
    drop.classList.remove('loading');
  }
}

$('card-pick').addEventListener('click', () => $('card-file').click());
$('card-file').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) void importCardFile(file);
  event.target.value = '';
});
const dropZone = $('card-drop');
dropZone.addEventListener('click', (event) => {
  if (event.target.id === 'card-pick') return;
  $('card-file').click();
});
dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  dropZone.classList.add('drag');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag'));
dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('drag');
  const file = event.dataTransfer.files?.[0];
  if (file) void importCardFile(file);
});
$('card-remove').addEventListener('click', () => {
  setCard(null);
  toast('角色卡已移除');
});

// 私密频道初始占位
(function seedPrivate() {
  const hint = document.createElement('p');
  hint.className = 'private-empty';
  hint.textContent = '这里只显示发给你一个人的内容：私密事件、GM 私信、只有你知情的线索。';
  $('private-stream').appendChild(hint);
})();

// 自动进入：已有会话时跳过入场页
if (session.name && session.roomId) {
  $('join-name').value = session.name;
  $('join-room').value = session.roomId;
  $('join-token').value = session.token || '';
  state.roomId = session.roomId;
  state.seq = storedSeq(session.roomId);
  $('join-screen').classList.add('hidden');
  $('game').classList.remove('hidden');
  $('room-id').textContent = session.roomId;
  connect();
}

// 入场页若有已存角色卡，显示预览
renderCardPreview();

// ------- 大厅房间列表：浏览/点选房间（故事名 = 世界观名）-------
let roomLobby = [];

async function loadRooms() {
  const box = $('room-list');
  if (!box) return;
  try {
    const res = await fetch('/api/rooms');
    const data = res.ok ? await res.json() : { rooms: [] };
    roomLobby = Array.isArray(data.rooms) ? data.rooms : [];
    renderRoomList();
  } catch {
    renderRoomListError();
  }
}

function renderRoomListError() {
  const box = $('room-list');
  if (!box) return;
  box.textContent = '';
  const p = document.createElement('p');
  p.className = 'room-list-empty';
  p.textContent = '房间列表加载失败，可手动填写房间号进入。';
  box.appendChild(p);
}

function renderRoomList() {
  const box = $('room-list');
  if (!box) return;
  box.textContent = '';
  if (!roomLobby.length) {
    const p = document.createElement('p');
    p.className = 'room-list-empty';
    p.textContent = '还没有房间，填个房间号开一桌吧。';
    box.appendChild(p);
    return;
  }
  for (const room of roomLobby) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'room-card';
    const name = document.createElement('span');
    name.className = 'room-card-name';
    name.textContent = room.name || '未命名酒馆';
    const meta = document.createElement('span');
    meta.className = 'room-card-meta';
    const bits = [`#${room.id}`, PHASE_LABEL[room.phase] ?? room.phase ?? '', `${room.online}/${room.total} 人`];
    if (room.locked) bits.push('口令');
    if (room.online === 0 && room.total > 0 && !room.hostOnline) bits.push('房主离线');
    meta.textContent = bits.filter(Boolean).join(' · ');
    card.append(name, meta);
    card.addEventListener('click', () => selectRoom(room));
    box.appendChild(card);
  }
}

function selectRoom(room) {
  $('join-room').value = room.id;
  state.roomId = room.id;
  if (room.locked && !$('join-token').value.trim()) {
    $('join-token').focus();
    toast('该房间需要口令');
    return;
  }
  const nameInput = $('join-name');
  if (nameInput.value.trim()) {
    $('join-form').requestSubmit();
  } else {
    nameInput.focus();
    toast('填写昵称后点“进入酒馆”');
  }
}

$('room-refresh').addEventListener('click', loadRooms);
if (!$('join-screen').classList.contains('hidden')) loadRooms();

// AI 队友角色下拉：拉取模板列表，分组为「通用性格 / 致敬角色」，保留当前选择
async function loadAiPersonalities() {
  const sel = $('ai-mate-personality');
  if (!sel) return;
  try {
    const res = await fetch('/api/ai-personalities');
    if (!res.ok) return;
    const data = await res.json();
    const list = Array.isArray(data.personalities) ? data.personalities : [];
    if (!list.length) return;
    const cur = sel.value;
    sel.textContent = '';
    const groups = { trait: [], hero: [] };
    for (const p of list) (groups[p.kind] || groups.trait).push(p);
    const mkGroup = (label, items) => {
      if (!items.length) return;
      const g = document.createElement('optgroup');
      g.label = label;
      for (const p of items) {
        const o = document.createElement('option');
        o.value = p.id;
        o.textContent = p.title ? `${p.name}·${p.title}` : p.name;
        g.appendChild(o);
      }
      sel.appendChild(g);
    };
    mkGroup('通用性格', groups.trait);
    mkGroup('致敬角色', groups.hero);
    if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
  } catch {
    /* 保留静态兜底 option */
  }
}
loadAiPersonalities();

// ------- M8 准备大厅事件 -------

async function importWorldviewFile(file) {
  try {
    const card = await parseCardFile(file);
    state.ws?.send(JSON.stringify({ type: 'worldview.set', card }));
    toast(`世界观卡「${card.name || '未知'}」已提交，属性模板生成中…`);
  } catch (error) {
    toast(error.message || '世界观卡解析失败', true);
  }
}

function submitRole() {
  const personality = $('role-personality').value.trim();
  const appearance = $('role-appearance').value.trim();
  if (!personality) {
    toast('请填写性格', true);
    return;
  }
  if (!state.attrReady) {
    toast('属性模板未就绪', true);
    return;
  }
  const attributes = { ...state.roleAttrs };
  state.ws?.send(JSON.stringify({ type: 'role.create', personality, appearance, attributes }));
  toast('角色已提交，等待确认');
}

$('worldview-upload').addEventListener('click', () => $('worldview-file').click());
$('worldview-file').addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) void importWorldviewFile(file);
  event.target.value = '';
});

// 预设世界观：加载列表 + 一键应用（免属性生成）。
async function loadWorldviewPresets() {
  try {
    const res = await fetch('/api/worldview/presets');
    if (!res.ok) return;
    const data = await res.json();
    const select = $('worldview-preset');
    select.innerHTML = '';
    for (const p of data.presets ?? []) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name}（${p.desc}）`;
      select.appendChild(opt);
    }
  } catch {
    /* 预设不可用则静默 */
  }
}
$('worldview-preset-apply').addEventListener('click', () => {
  const presetId = $('worldview-preset').value;
  if (!presetId) {
    toast('没有可用预设', true);
    return;
  }
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    toast('尚未连接', true);
    return;
  }
  state.ws.send(JSON.stringify({ type: 'worldview.preset', presetId }));
  toast('已应用预设世界观，属性已就位，可创建角色');
});

// ------- 世界模板：保存当前世界 / 载入已存世界 / 删除 -------
$('world-save').addEventListener('click', () => {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    toast('尚未连接', true);
    return;
  }
  const def = state.worldview?.name || '';
  const name = window.prompt('保存为哪个世界名？（下次可直接载入，含地图/世界书/NPC/属性）', def);
  if (name === null) return;
  setWorldTemplateState('保存中…');
  state.ws.send(JSON.stringify({ type: 'world.save', name: name.trim() }));
});
$('world-apply').addEventListener('click', () => {
  const id = $('world-template-select').value;
  if (!id) {
    toast('没有可选的世界', true);
    return;
  }
  setWorldTemplateState('载入中…');
  state.ws.send(JSON.stringify({ type: 'world.apply', templateId: id }));
});
$('world-delete').addEventListener('click', () => {
  const id = $('world-template-select').value;
  if (!id) {
    toast('没有可选的世界', true);
    return;
  }
  const t = state.worldTemplates.find((x) => x.id === id);
  if (!window.confirm(`删除已保存的世界「${t?.name || id}」？`)) return;
  state.ws?.send(JSON.stringify({ type: 'world.delete', templateId: id }));
});
void loadWorldviewPresets();

// AI 生成世界书：房主输入文本 -> 后端按专业规范生成。
$('worldbook-gen').addEventListener('click', () => {
  const text = $('worldbook-text').value.trim();
  if (!text) {
    toast('请先输入想要的世界描述', true);
    return;
  }
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    toast('尚未连接', true);
    return;
  }
  state.ws.send(JSON.stringify({ type: 'worldbook.generate', text }));
  setWorldbookGenState('generating');
});

// 查看世界书：房主拉取完整条目（含 GM 私藏）。
$('worldbook-view').addEventListener('click', () => {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    toast('尚未连接', true);
    return;
  }
  state.ws.send(JSON.stringify({ type: 'worldbook.get' }));
});
$('worldbook-close').addEventListener('click', closeWorldbookPanel);
  // 关键词图片灯箱（DOC-16）：关闭按钮 + 点击遮罩关闭。
  $('art-close').addEventListener('click', closeArt);
  $('art-modal').addEventListener('click', (e) => {
    if (e.target.id === 'art-modal') closeArt();
  });
$('worldbook-save').addEventListener('click', sendWorldbookSet);
$('worldbook-add').addEventListener('click', () => {
  state.worldbook.entries.push({
    id: `wb_edit_${Date.now()}`,
    category: '总纲',
    keys: ['新条目'],
    content: '',
    constant: false,
    priority: 0,
    layer: 'public',
  });
  openWorldbookPanel();
});
// 点击遮罩关闭
$('worldbook-modal').addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeWorldbookPanel();
});

$('role-save').addEventListener('click', submitRole);

// ------- LLM 配置管理面板（多角色分工：不同 key 负责不同工作） -------

let llmPresets = [];
let llmRoles = [];
let llmConfig = null;
let llmActiveRole = 'narrator';
let llmSelectedPreset = null;

function setLlmStatus(text, tone = '') {
  const status = $('llm-status');
  status.textContent = text;
  status.className = `lobby-note ${tone}`;
}

function renderRoleTabs() {
  const tabs = $('llm-role-tabs');
  if (!tabs) return;
  tabs.textContent = '';
  for (const r of llmRoles) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `llm-role-tab ${r.id === llmActiveRole ? 'active' : ''}`;
    btn.textContent = r.label;
    btn.dataset.role = r.id;
    btn.title = r.desc || '';
    btn.addEventListener('click', () => {
      llmActiveRole = r.id;
      llmSelectedPreset = null;
      renderRoleTabs();
      fillRoleForm();
    });
    tabs.appendChild(btn);
  }
}

function fillRoleForm() {
  const role = llmConfig?.roles?.[llmActiveRole];
  if (!role) return;
  $('llm-baseurl').value = role.baseUrl || '';
  $('llm-model').value = role.model || '';
  $('llm-apikey').value = ''; // 不回填完整 key（仅脱敏展示）
  const status = role.enabled
    ? `[${llmActiveRole}] 当前：${role.model}（已启用）`
    : `[${llmActiveRole}] 未启用，将走规则降级`;
  setLlmStatus(status, role.enabled ? 'ok' : '');
  refreshLlmLine();
}

async function loadLlmConfig() {
  try {
    const [cfg, presets, rolesRes] = await Promise.all([
      fetch('/api/llm').then((r) => r.json()),
      fetch('/api/llm/presets').then((r) => r.json()),
      fetch('/api/llm/roles').then((r) => r.json()),
    ]);
    llmConfig = cfg;
    llmPresets = presets.presets || [];
    llmRoles = rolesRes.roles || [];
    const sel = $('llm-preset');
    sel.textContent = '';
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = '— 选择预设（自动填充） —';
    sel.appendChild(empty);
    for (const p of llmPresets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    }
    llmSelectedPreset = null;
    renderRoleTabs();
    fillRoleForm();
  } catch {
    setLlmStatus('读取配置失败', 'err');
  }
}

function openLlmModal() {
  $('llm-modal').classList.remove('hidden');
  void loadLlmConfig();
}

function closeLlmModal() {
  $('llm-modal').classList.add('hidden');
}

$('llm-preset').addEventListener('change', (event) => {
  const p = llmPresets.find((x) => x.id === event.target.value);
  if (!p) return;
  llmSelectedPreset = p;
  $('llm-baseurl').value = p.baseUrl || '';
  $('llm-model').value = p.model || '';
  $('llm-apikey').value = p.apiKey || '';
  setLlmStatus(`[${llmActiveRole}] 已填充预设：${p.name}`, '');
});

$('llm-test').addEventListener('click', async () => {
  const body = {
    role: llmActiveRole,
    baseUrl: $('llm-baseurl').value.trim(),
    apiKey: llmKeyToSend(),
    model: $('llm-model').value.trim(),
    responseFormat: llmSelectedPreset?.responseFormat,
  };
  setLlmStatus('测试中…', '');
  try {
    const res = await fetch('/api/llm/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.json());
    setLlmStatus(res.ok ? `连接成功（${res.latency}ms）` : `失败：${res.error || '未知错误'}`, res.ok ? 'ok' : 'err');
  } catch {
    setLlmStatus('测试请求失败', 'err');
  }
});

// 提交给后端的 key：脱敏形态（sk-****）或空一律视为"未修改"，避免把真实密钥覆盖成掩码
function llmKeyToSend() {
  const raw = $('llm-apikey').value.trim();
  return /[*]{2,}|…/.test(raw) ? '' : raw;
}

$('llm-save').addEventListener('click', async () => {
  const body = {
    role: llmActiveRole,
    baseUrl: $('llm-baseurl').value.trim(),
    apiKey: llmKeyToSend(),
    model: $('llm-model').value.trim(),
    responseFormat: llmSelectedPreset?.responseFormat,
  };
  setLlmStatus('保存中…', '');
  try {
    const res = await fetch('/api/llm', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.json());
    const role = res.roles?.[llmActiveRole];
    if (role?.enabled) {
      setLlmStatus(`[${llmActiveRole}] 已激活：${role.model}（${role.baseUrl}）`, 'ok');
      toast(`角色「${llmActiveRole}」已切换：${role.model}`);
      llmConfig = res;
      refreshLlmLine();
    } else {
      setLlmStatus(`[${llmActiveRole}] 已保存，但配置不完整（未启用）`, 'err');
    }
  } catch {
    setLlmStatus('保存失败', 'err');
  }
});

$('llm-open-join').addEventListener('click', openLlmModal);
$('llm-open-top').addEventListener('click', openLlmModal);
$('llm-close').addEventListener('click', closeLlmModal);
$('llm-modal').addEventListener('click', (event) => {
  if (event.target === $('llm-modal')) closeLlmModal();
});

// 叙事预设：主 API 提示词预设，全员可改。
$('preset-open').addEventListener('click', openPresetModal);
$('preset-close').addEventListener('click', closePresetModal);
$('preset-modal').addEventListener('click', (event) => {
  if (event.target === $('preset-modal')) closePresetModal();
});
$('info-open').addEventListener('click', openInfoModal);
$('info-close').addEventListener('click', closeInfoModal);
$('info-modal').addEventListener('click', (event) => {
  if (event.target === $('info-modal')) closeInfoModal();
});
for (const tabBtn of document.querySelectorAll('.info-tab')) {
  tabBtn.addEventListener('click', () => switchInfoTab(tabBtn.dataset.infoTab));
}

// ---------- 移动端三栏底部 Tab 主导航（playing；桌面三栏不受影响）----------
function setMobileTab(id) {
  $('layout').dataset.mtab = id;
  for (const b of document.querySelectorAll('.mobile-tab')) {
    b.classList.toggle('active', b.dataset.mtab === id);
  }
  if (id === 'left' && state.snapshot) renderMap(state.snapshot);
  // 面板切回可见后，等布局稳定把叙事/私密滚到底并恢复跟随
  requestAnimationFrame(() => {
    if (id === 'stream') publicQueue.scrollToBottom();
    if (id === 'right') privateQueue.scrollToBottom();
  });
  try {
    localStorage.setItem('prism.mtab', id);
  } catch {
    /* ignore */
  }
}
for (const b of document.querySelectorAll('.mobile-tab')) {
  b.addEventListener('click', () => setMobileTab(b.dataset.mtab));
}
let initMtab = 'stream';
try {
  initMtab = localStorage.getItem('prism.mtab') || 'stream';
} catch {
  /* ignore */
}
setMobileTab(initMtab);

// ---------- 地图全屏（canvas 铺满视口，renderMap 依 clientWidth 高清重绘）----------
function toggleMapFullscreen() {
  const canvas = $('map');
  const fs = canvas.classList.toggle('map-fs');
  const btnEl = $('map-fullscreen');
  if (btnEl) btnEl.textContent = fs ? '退出全屏' : '全屏';
  let close = $('map-fs-close');
  if (fs && !close) {
    close = document.createElement('button');
    close.id = 'map-fs-close';
    close.type = 'button';
    close.className = 'btn ghost map-fs-close';
    close.textContent = '退出全屏';
    close.addEventListener('click', toggleMapFullscreen);
    document.body.appendChild(close);
  } else if (!fs && close) {
    close.remove();
  }
  requestAnimationFrame(() => {
    if (state.snapshot) renderMap(state.snapshot);
  });
}
$('map-fullscreen').addEventListener('click', toggleMapFullscreen);
$('map').addEventListener('click', () => {
  if ($('map').classList.contains('map-fs')) toggleMapFullscreen();
});
$('preset-add').addEventListener('click', async () => {
  const id = $('preset-new-id').value.trim();
  const name = $('preset-new-name').value.trim();
  const content = $('preset-new-content').value;
  if (!id || !name) {
    toast('请填写预设 ID 和名称', true);
    return;
  }
  try {
    const res = await fetch('/api/narrator-presets', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name, content }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      toast(err.error || '新增失败', true);
      return;
    }
    $('preset-new-id').value = '';
    $('preset-new-name').value = '';
    $('preset-new-content').value = '';
    toast(`已新增预设 ${name}`);
    await loadNarratorPresets();
  } catch {
    toast('新增失败', true);
  }
});

// ---------- 主题切换（白天/黑夜）：localStorage 持久化，默认跟随系统 ----------
function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}
function updateThemeButtons() {
  const light = currentTheme() === 'light';
  const top = $('theme-toggle');
  if (top) top.textContent = light ? '黑夜' : '白天';
  const join = $('theme-toggle-join');
  if (join) join.textContent = light ? '切换黑夜模式' : '切换白天模式';
}
function toggleTheme() {
  const next = currentTheme() === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem('prism.theme', next);
  } catch {
    /* 隐私模式忽略 */
  }
  updateThemeButtons();
}
$('theme-toggle').addEventListener('click', toggleTheme);
$('theme-toggle-join').addEventListener('click', toggleTheme);
updateThemeButtons();

// ------- AI 队友 -------

$('ai-mate-add').addEventListener('click', () => {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    toast('尚未连接', true);
    return;
  }
  const personality = $('ai-mate-personality').value;
  const mateName = $('ai-mate-personality').selectedOptions[0]?.textContent || personality;
  state.ws.send(JSON.stringify({ type: 'aiMate.add', payload: { personality } }));
  toast(`已请求添加 AI 队友（${mateName}）`);
});

// ------- 离开房间：清会话回入场页（可换房间当房主） -------
$('leave-room').addEventListener('click', () => {
  if (!window.confirm('离开当前房间？会清除本机会话并返回入场页（换新房间即可当房主）。')) return;
  localStorage.removeItem('prism.session');
  try {
    const seq = seqKey(state.roomId);
    localStorage.removeItem(seq);
  } catch {
    /* 无 seq */
  }
  try {
    state.ws?.close();
  } catch {
    /* 已断开 */
  }
  location.reload();
});
