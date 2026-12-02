// 掷骰与属性修正（L0）。可复现：同一 seed 必得同一结果（DOC-04 检定）。
// 种子由动作标识派生，不依赖时间或随机源，保证重放一致。

export function hashString(str) {
  // FNV-1a 32 位，快速且稳定
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

// mulberry32：确定性 PRNG，返回 [0,1)
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 掷 dice 面骰 count 颗，seed 派生自 seedKey（如 actionId）
export function rollDice({ sides = 20, count = 1, seedKey = '' } = {}) {
  const seed = hashString(String(seedKey));
  const rand = mulberry32(seed);
  const rolls = [];
  for (let i = 0; i < count; i += 1) {
    rolls.push(Math.floor(rand() * sides) + 1);
  }
  return { rolls, total: rolls.reduce((sum, value) => sum + value, 0), seed };
}

// D&D 5e 风格修正：value 10 对应 +0，每 2 点一档
export function abilityModifier(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.floor((num - 10) / 2);
}

// 一次能力检定：d20 + 修正 vs DC
export function abilityCheck({ seedKey, ability = 'dex', score = 10, dc = 15, modifier = null } = {}) {
  const mod = modifier ?? abilityModifier(score);
  const { rolls, total: rawTotal, seed } = rollDice({ sides: 20, count: 1, seedKey });
  const total = rawTotal + mod;
  return {
    ability,
    dc,
    roll: rawTotal,
    mod,
    total,
    success: total >= dc,
    seed,
    seedKey,
  };
}

// 判定 requiresCheck 是否合法（供 arbiter 校验模型输出）
export function isValidCheck(raw) {
  if (!raw || typeof raw !== 'object') return false;
  const dc = Number(raw.dc);
  if (!Number.isFinite(dc) || dc < 1 || dc > 40) return false;
  if (typeof raw.ability !== 'string' || !raw.ability.trim() || raw.ability.length > 24) return false;
  return true;
}
