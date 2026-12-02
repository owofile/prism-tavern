/* 状态栏（TASK-01）：从叙事文本里抽出紧凑状态标记，渲染成 DOM 状态条。
 *
 * 设计要点：
 *   1. 语法轻量：[血量]120/200、[HP:120/200]、【魔力 45/80】、[耐力]60、[心情]+3、[饱食]80%
 *   2. 保护区间：代码围栏 ``` / ~~~ 与行内 `code` 里的示范文本一律不解析，
 *      否则 GM 贴规则说明时会把示例渲染成状态条。
 *   3. 借鉴其"严格校验 + 优雅降级"：半截标记、非数字、分母为 0 或负数，全部原样留在正文，
 *      不抛错、不吞正文、不计入条数。
 *   4. 渲染零 innerHTML：全部 createElement + textContent；唯一的内联样式是进度条宽度的
 *      计算结果（数字百分比），与 app.js 既有安全策略一致（前端不引 markdown / DOMPurify）。
 *
 * 形态：IIFE 挂全局（零构建），同时导出 CommonJS 接口，供 Node 测试用 vm 直接加载。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PrismStatusBar = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_TOKENS = 8;   // 单条叙事最多 8 个状态，防止刷屏
  var MAX_LABEL = 14;   // 标签长度上限
  var MAX_INNER = 24;   // 括号内整体长度上限（半截/超长写法自动不认）

  // 捕获组顺序（两条共用）：1=label 2=value 3=percentSign 4=max
  var PATTERN_SPLIT = '[\\[【]([^\\[\\]【】\\n]{1,' + MAX_INNER + '})[\\]】]\\s?([+-]?\\d+(?:\\.\\d+)?)(%?)(?:\\s*/\\s*([+-]?\\d+(?:\\.\\d+)?))?';
  var PATTERN_INLINE = '[\\[【]([^\\[\\]【】\\n]{1,' + MAX_LABEL + '})[：:\\s]+([+-]?\\d+(?:\\.\\d+)?)(%?)(?:\\s*/\\s*([+-]?\\d+(?:\\.\\d+)?))?[\\]】]';
  var PROTECTED_SOURCE = '```[\\s\\S]*?(?:```|$)|~~~[\\s\\S]*?(?:~~~|$)|`[^`\\n]*`';

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  function num(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    var n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  function cleanLabel(raw) {
    var label = String(raw === undefined || raw === null ? '' : raw)
      .replace(/[\u0000-\u001f]/g, ' ')
      .trim();
    if (!label || label.length > MAX_LABEL) return null;
    return label;
  }

  function protectedRanges(text) {
    var out = [];
    var re = new RegExp(PROTECTED_SOURCE, 'g');
    var m;
    while ((m = re.exec(text)) !== null) {
      out.push([m.index, m.index + m[0].length]);
      if (m[0].length === 0) re.lastIndex++;
    }
    return out;
  }

  function isProtected(ranges, index) {
    for (var i = 0; i < ranges.length; i++) {
      if (index >= ranges[i][0] && index < ranges[i][1]) return true;
    }
    return false;
  }

  // 把一次匹配转成 token；返回 null 表示"看着像但不是"，交给正文原样显示。
  function readToken(m) {
    var label = cleanLabel(m[1]);
    if (!label) return null;
    var value = num(m[2]);
    if (value === null) return null;
    var max = num(m[4]);
    // 写了分母却非法（0、负数、非数字）时整条不认，原样留在正文：
    // 把 "10/0" 悄悄降级成 "10" 会让玩家看到错误数值，比不显示更糟。
    if (m[4] !== undefined && m[4] !== '' && (max === null || max <= 0)) return null;
    var unit = m[3] ? '%' : '';
    var signed = /^[+-]/.test(String(m[2]));
    var percent = max !== null ? clamp((value / max) * 100, 0, 100) : null;
    return {
      label: label,
      value: value,
      max: max,
      percent: percent,
      unit: unit,
      delta: signed ? (value < 0 ? -1 : 1) : 0,
      raw: m[0],
      start: m.index,
      end: m.index + m[0].length
    };
  }

  function collect(text) {
    var ranges = protectedRanges(text);
    var found = [];
    // 先内嵌式（更具体），再跨括号式；重叠的后来者会被丢弃。
    [PATTERN_INLINE, PATTERN_SPLIT].forEach(function (source) {
      var re = new RegExp(source, 'g');
      var m;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        if (isProtected(ranges, m.index)) continue;
        var token = readToken(m);
        if (token) found.push(token);
      }
    });
    found.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
    var accepted = [];
    var cursor = -1;
    for (var i = 0; i < found.length && accepted.length < MAX_TOKENS; i++) {
      if (found[i].start < cursor) continue;          // 与已接受的区间重叠
      accepted.push(found[i]);
      cursor = found[i].end;
    }
    return accepted;
  }

  // 抽出标记 -> { text: 剥离后的正文, tokens: [...] }
  function parseStatusTokens(input) {
    var text = String(input === undefined || input === null ? '' : input);
    var tokens = collect(text);
    if (!tokens.length) return { text: text, tokens: [] };
    var out = '';
    var last = 0;
    for (var i = 0; i < tokens.length; i++) {
      out += text.slice(last, tokens[i].start);
      last = tokens[i].end;
    }
    out += text.slice(last);
    out = out
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { text: out, tokens: tokens };
  }

  function toneFor(token) {
    if (token.delta) return token.delta > 0 ? 'ok' : 'danger';
    if (token.percent === null) return 'flat';
    if (token.percent <= 25) return 'danger';
    if (token.percent <= 60) return 'warn';
    return 'ok';
  }

  function valueText(token) {
    var str = token.max === null
      ? (token.delta > 0 ? '+' + token.value : String(token.value))
      : token.value + ' / ' + token.max;
    if (token.unit) str += token.unit;
    if (token.delta) str += token.delta > 0 ? ' ▲' : ' ▼';
    return str;
  }

  // 纯 DOM 构建状态栏；无 document（测试/SSR）返回 null。
  function buildStatusBar(tokens) {
    if (typeof document === 'undefined' || !tokens || !tokens.length) return null;
    var box = document.createElement('div');
    box.className = 'statusbar';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', '状态栏');
    tokens.forEach(function (token) {
      var item = document.createElement('div');
      item.className = 'statusbar-item tone-' + toneFor(token);
      if (item.dataset) item.dataset.statusLabel = token.label;

      var label = document.createElement('span');
      label.className = 'statusbar-label';
      label.textContent = token.label;
      item.appendChild(label);

      if (token.percent !== null) {
        var track = document.createElement('span');
        track.className = 'statusbar-track';
        var fill = document.createElement('span');
        fill.className = 'statusbar-fill';
        fill.style.width = token.percent.toFixed(1) + '%';
        track.appendChild(fill);
        item.appendChild(track);
      }

      var value = document.createElement('span');
      value.className = 'statusbar-value';
      value.textContent = valueText(token);
      item.appendChild(value);

      box.appendChild(item);
    });
    return box;
  }

  return {
    parseStatusTokens: parseStatusTokens,
    buildStatusBar: buildStatusBar,
    toneFor: toneFor,
    valueText: valueText,
    MAX_TOKENS: MAX_TOKENS
  };
});
