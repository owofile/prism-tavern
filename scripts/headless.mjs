// 无头遥测运行器（Headless Test Runner + Telemetry）
// 统一入口：跑 mock 单测 / 端到端 / 真模型 live / 连续 stress，并把每次运行写入
// data/headless-runs.jsonl 便于追踪与复盘。所有 suite 都无头（不依赖浏览器/真人）。
//
// 用法（全部无头）：
//   node scripts/headless.mjs                    跑 mock 单测（unit）
//   node scripts/headless.mjs --suite unit       指定套件：unit|e2e|live|boundaries|verify-wb
//   node scripts/headless.mjs --repeat 5         连续跑同一套件 5 次（stress）
//   node scripts/headless.mjs --all              按顺序跑 boundaries+unit+e2e+verify-wb
//   node scripts/headless.mjs --list             列出模块×测试追踪矩阵
//   node scripts/headless.mjs --report           查看最近 20 次运行遥测
//   node scripts/headless.mjs --watch 30         每 30s 重复 unit（长时间稳定性观察）
//
// 环境变量：
//   HEADLESS_DATA_DIR  遥测落盘目录（默认 ./data）
//   HEADLESS_ONLY      只跑含这些关键字的测试文件（逗号分隔，如 "arbiter,emergence"）
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync, mkdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = process.env.HEADLESS_DATA_DIR || join(ROOT, 'data');
const TELEMETRY_FILE = join(DATA_DIR, 'headless-runs.jsonl');

const SERVER_DIR = join(ROOT, 'server');
const TEST_DIR = join(ROOT, 'test');
const SCRIPTS_DIR = join(ROOT, 'scripts');

const SUITES = {
  unit: () => [...readdirSync(TEST_DIR).filter((f) => f.endsWith('.test.js')).map((f) => join(TEST_DIR, f))],
  e2e: () => [join(TEST_DIR, 'flow-e2e.test.js')],
  boundaries: () => [join(SCRIPTS_DIR, 'check-boundaries.mjs')],
  live: () => [join(SCRIPTS_DIR, 'play-live.mjs')],
  'verify-wb': () => [join(SCRIPTS_DIR, 'verify-wb.mjs')],
};

function now() {
  return new Date().toISOString();
}

// 解析 node --test 的 TAP 输出：pass/fail 计数。
// node 摘要行形如 `# pass 12`（TAP）或 `ℹ pass 12`（piped，U+2139），两种都认。
function parseTap(text) {
  const count = (label) => {
    const m = new RegExp(`[#ℹ]\\s*${label}\\s+(\\d+)`).exec(text);
    return m ? Number(m[1]) : null;
  };
  return { pass: count('pass'), fail: count('fail'), tests: count('tests') };
}

function writeTelemetry(rec) {
  try {
    mkdirSync(dirname(TELEMETRY_FILE), { recursive: true });
    appendFileSync(TELEMETRY_FILE, `${JSON.stringify(rec)}\n`, 'utf8');
    // 自限：超 512 行就只留最近 256（避免追踪文件无限膨胀）
    const lines = readFileSync(TELEMETRY_FILE, 'utf8').split('\n').filter(Boolean);
    if (lines.length > 512) {
      writeFileSync(TELEMETRY_FILE, lines.slice(-256).join('\n') + '\n', 'utf8');
    }
  } catch {
    /* 遥测失败不影响运行 */
  }
}

function runSuite(suite, files, { repeat = 1, only = null } = {}) {
  const results = [];
  for (let i = 0; i < repeat; i += 1) {
    const started = Date.now();
    const filtered = only ? files.filter((f) => only.some((k) => f.toLowerCase().includes(k.toLowerCase()))) : files;
    if (!filtered.length) {
      results.push({ round: i + 1, ok: false, pass: 0, fail: 0, ms: 0, error: 'no-files-match-only' });
      continue;
    }
    const isScript = suite === 'boundaries' || suite === 'live' || suite === 'verify-wb';
    const args = isScript
      ? [filtered[0]]
      : ['--test', ...filtered];
    const run = spawnSync(process.execPath, args, {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: suite === 'live' ? 900000 : 300000,
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    const ms = Date.now() - started;
    const out = `${run.stdout || ''}\n${run.stderr || ''}`;
    const tap = parseTap(out);
    const ok = run.status === 0;
    const rec = {
      ts: now(),
      suite,
      round: i + 1,
      repeat,
      files: filtered.map((f) => f.replace(ROOT, '.').replace(/\\/g, '/')),
      ok,
      pass: tap.pass ?? null,
      fail: tap.fail ?? null,
      tests: tap.tests ?? null,
      ms,
      status: run.status,
      error: run.error?.message || (ok ? null : (out.match(/AssertionError[\s\S]{0,120}/)?.[0] || out.slice(-180))),
      node: process.version,
    };
    writeTelemetry(rec);
    results.push(rec);
    const label = `[${suite}${repeat > 1 ? ` #${i + 1}/${repeat}` : ''}]`;
    const detail = rec.tests != null ? `${rec.tests} tests / pass ${rec.pass} / fail ${rec.fail}` : (ok ? 'OK' : 'FAIL');
    console.log(`${label} ${ok ? 'PASS' : 'FAIL'} ${detail} ${(ms / 1000).toFixed(1)}s ${rec.files.map((f) => f.split('/').pop()).join(',')}`);
  }
  return results;
}

// 从测试文件提取被引用的 server 模块名（支持 from/import()/require，处理 .js 后缀）
function extractServerImports(text) {
  const specs = new Set();
  for (const m of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) specs.add(m[1]);
  for (const m of text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(m[1]);
  for (const m of text.matchAll(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specs.add(m[1]);
  const names = new Set();
  for (const s of specs) {
    if (!s.includes('/server/')) continue;
    const base = s.split('/server/')[1].replace(/\.js$/, '').split('/')[0];
    if (base) names.add(base);
  }
  return names;
}

function listMatrix() {
  const serverFiles = readdirSync(SERVER_DIR).filter((f) => f.endsWith('.js')).map((f) => f.replace('.js', ''));
  const testFiles = readdirSync(TEST_DIR).filter((f) => f.endsWith('.test.js'));
  const modToTests = new Map();
  for (const t of testFiles) {
    const text = readFileSync(join(TEST_DIR, t), 'utf8');
    for (const mod of extractServerImports(text)) {
      if (!serverFiles.includes(mod)) continue;
      if (!modToTests.has(mod)) modToTests.set(mod, []);
      modToTests.get(mod).push(t.replace('.test.js', ''));
    }
  }
  const covered = new Set(modToTests.keys());
  console.log('\n=== 模块 × 无头测试 追踪矩阵 ===');
  console.log('（server 模块 → 被哪些 test 文件直接 import）\n');
  for (const mod of serverFiles) {
    const importers = modToTests.get(mod) || [];
    const mark = importers.length ? '' : '  ⚠ 无测试引用';
    console.log(`${mod.padEnd(28)} ${(importers.join(', ') || '—').padEnd(40)}${mark}`);
  }
  const uncovered = serverFiles.filter((m) => !covered.has(m));
  console.log(`\n覆盖 ${covered.size}/${serverFiles.length} 个服务端模块；未直接覆盖：${uncovered.join(', ') || '无'}`);
  return { serverFiles, testFiles, covered, modToTests };
}

function report() {
  if (!existsSync(TELEMETRY_FILE)) {
    console.log('尚无遥测记录。先跑：node scripts/headless.mjs');
    return;
  }
  const lines = readFileSync(TELEMETRY_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const recent = lines.slice(-20);
  console.log(`\n=== 最近 ${recent.length} 次无头运行（共 ${lines.length} 次）===\n`);
  for (const r of recent) {
    const detail = r.tests != null ? `${r.tests}t/${r.pass}p/${r.fail}f` : (r.ok ? 'OK' : 'FAIL');
    console.log(`${r.ts.slice(11, 19)}  ${r.suite.padEnd(10)} ${(r.ok ? 'PASS' : 'FAIL').padEnd(5)} ${detail.padEnd(16)} ${(r.ms / 1000).toFixed(1)}s ${r.files.map((f) => f.split('/').pop()).join(',')}`);
  }
  const fails = lines.filter((r) => !r.ok);
  console.log(`\n累计 ${lines.length} 次，失败 ${fails.length} 次（${(fails.length / lines.length * 100).toFixed(1)}%）`);
}

function main() {
  const argv = process.argv.slice(2);
  const flag = (name) => argv.includes(name);
  const opt = (name, def) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : def;
  };
  if (flag('--list')) return listMatrix();
  if (flag('--report')) return report();

  const suite = opt('--suite', 'unit');
  const repeat = Number(opt('--repeat', '1')) || 1;
  const onlyRaw = (opt('--only', '') || process.env.HEADLESS_ONLY || '').trim();
  const only = onlyRaw ? onlyRaw.split(',').map((s) => s.trim()).filter(Boolean) : null;

  if (flag('--all')) {
    for (const s of ['boundaries', 'unit', 'e2e', 'verify-wb']) {
      const files = SUITES[s]();
      runSuite(s, files, { repeat, only });
    }
    return report();
  }
  if (flag('--watch')) {
    const every = Number(opt('--watch', '30')) * 1000;
    const files = SUITES[suite]();
    console.log(`长稳观察：每 ${every / 1000}s 跑 [${suite}]（Ctrl+C 停止）`);
    const loop = () => {
      runSuite(suite, files, { repeat: 1, only });
    };
    loop();
    setInterval(loop, every);
    return;
  }
  if (!SUITES[suite]) {
    console.error(`未知套件：${suite}。可用：${Object.keys(SUITES).join(' | ')}`);
    process.exitCode = 1;
    return;
  }
  const files = SUITES[suite]();
  const results = runSuite(suite, files, { repeat, only });
  const anyFail = results.some((r) => !r.ok);
  if (flag('--report')) report();
  process.exitCode = anyFail ? 1 : 0;
}

main();