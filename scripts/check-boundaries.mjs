// 架构边界静态检查（防依赖倒置与循环）。
// 运行：node scripts/check-boundaries.mjs  或  npm run check
// 规则定义见 docs/ARCHITECTURE.md 第 2 节与 docs/MODULES.md。
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SERVER_DIR = join(ROOT, 'server');

const LAYERS = {
  L0: new Set(['state', 'log', 'protocol', 'narrator', 'cards', 'worldbook', 'worldbook-gen', 'narrator-presets', 'world-templates', 'emergence', 'ai-telemetry', 'ratelimit', 'tokens', 'dice', 'persistence', 'logger', 'attributes', 'worldview', 'worldviews']),
  L1: new Set(['perception', 'context']),
  L2: new Set(['arbiter', 'sequencer', 'ai-mate']),
  L3: new Set(['room', 'hub', 'ws', 'lobby']),
  L4: new Set(['app', 'index', 'config', 'llm', 'llm-manager']),
};

const RUNNER = new Set(['room', 'hub', 'app', 'index']);
const LINE_BUDGET = 600;
// 核心编排模块允许更高预算（room 承载多人/回合/仲裁/AI 队友编排）。
const LINE_BUDGET_OVERRIDE = { room: 700 };

function layerOf(name) {
  for (const [layer, names] of Object.entries(LAYERS)) {
    if (names.has(name)) return layer;
  }
  return null;
}

function parseImports(source) {
  const imports = [];
  const re = /import\s+(?:[\s\S]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/g;
  let match;
  while ((match = re.exec(source)) !== null) imports.push(match[1]);
  return imports;
}

const errors = [];
const warnings = [];

async function main() {
  const files = (await readdir(SERVER_DIR)).filter((file) => file.endsWith('.js'));
  const moduleName = new Map();

  const sources = new Map();
  for (const file of files) {
    const name = file.replace(/\.js$/, '');
    const path = join(SERVER_DIR, file);
    const source = await readFile(path, 'utf8');
    sources.set(name, { source, path, imports: [] });
    moduleName.set(name, path);

    const lines = source.split('\n').length;
    const budget = LINE_BUDGET_OVERRIDE[name] ?? LINE_BUDGET;
    if (lines > budget) errors.push(`${name}.js: 超过行数预算 ${budget}（当前 ${lines}）`);
    else if (lines > 450) warnings.push(`${name}.js: 接近行数预算（${lines}）`);
  }

  // 解析相对导入
  for (const [name, record] of sources) {
    for (const spec of parseImports(record.source)) {
      const target = spec.replace(/\.js$/, '');
      const targetName = target.split('/').filter(Boolean).pop();
      record.imports.push(targetName);
    }
  }

  // 依赖方向规则
  const forbidden = {
    L0: RUNNER,
    L1: RUNNER,
    arbiter: new Set(['room', ...RUNNER]),
    room: new Set(['hub', 'app', 'index']),
    lobby: new Set(['room', 'hub', 'app', 'index']),
    hub: new Set(['app', 'index']),
    app: new Set(['index']),
  };

  for (const [name, record] of sources) {
    const ruleKey = layerOf(name) === 'L0' || layerOf(name) === 'L1' ? layerOf(name) : name;
    const blockList = forbidden[ruleKey];
    if (!blockList) continue;
    for (const target of record.imports) {
      if (blockList.has(target)) {
        errors.push(`${name}.js -> ${target}.js：违反依赖方向（${ruleKey} 不应导入运行时）`);
      }
    }
  }

  // 循环依赖
  const visiting = new Set();
  const visited = new Set();
  const cycle = (name, stack) => {
    if (visiting.has(name)) {
      const start = stack.indexOf(name);
      errors.push(`循环依赖: ${[...stack.slice(start), name].join(' -> ')}`);
      return;
    }
    if (visited.has(name)) return;
    visiting.add(name);
    for (const target of sources.get(name)?.imports ?? []) {
      if (sources.has(target)) cycle(target, [...stack, name]);
    }
    visiting.delete(name);
    visited.add(name);
  };
  for (const name of sources.keys()) cycle(name, []);

  // 前端：零构建，不允许 import
  const frontend = await readFile(join(ROOT, 'public', 'app.js'), 'utf8');
  if (/^\s*import\s/m.test(frontend)) {
    errors.push('public/app.js: 出现 import，零构建前端不允许模块导入');
  }

  for (const warning of warnings) console.log(`WARN  ${warning}`);
  if (errors.length) {
    for (const error of errors) console.log(`ERROR ${error}`);
    console.log(`\n架构边界检查失败：${errors.length} 处`);
    process.exit(1);
  }
  console.log(`架构边界检查通过：${sources.size} 个服务端模块，无依赖倒置 / 无循环 / 前端零导入`);
}

main().catch((error) => {
  console.error('检查脚本失败', error);
  process.exit(1);
});
