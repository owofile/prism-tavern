import test from 'node:test';
import assert from 'node:assert/strict';
import { hashString, rollDice, abilityModifier, abilityCheck, isValidCheck } from '../server/dice.js';

test('hashString 稳定且分布基本均匀', () => {
  assert.equal(hashString('ac_1'), hashString('ac_1'));
  assert.notEqual(hashString('ac_1'), hashString('ac_2'));
});

test('rollDice 可复现：同一 seedKey 结果一致，范围合法', () => {
  const a = rollDice({ sides: 20, count: 1, seedKey: 'ac_fixed' });
  const b = rollDice({ sides: 20, count: 1, seedKey: 'ac_fixed' });
  assert.deepEqual(a, b);
  assert.ok(a.rolls[0] >= 1 && a.rolls[0] <= 20);

  const multi = rollDice({ sides: 6, count: 3, seedKey: 'ac_3d6' });
  assert.equal(multi.rolls.length, 3);
  assert.equal(multi.total, multi.rolls.reduce((s, v) => s + v, 0));
});

test('abilityModifier：D&D 5e 档位', () => {
  assert.equal(abilityModifier(10), 0);
  assert.equal(abilityModifier(18), 4);
  assert.equal(abilityModifier(3), -4);
  assert.equal(abilityModifier('x'), 0);
});

test('abilityCheck：同一动作可复现，success 由 total vs dc 决定', () => {
  const first = abilityCheck({ seedKey: 'ac_check_1', ability: 'dex', score: 14, dc: 15 });
  const second = abilityCheck({ seedKey: 'ac_check_1', ability: 'dex', score: 14, dc: 15 });
  assert.deepEqual(first, second);
  assert.equal(first.total, first.roll + first.mod);
  assert.equal(first.success, first.total >= 15);
  assert.equal(first.mod, 2);
});

test('abilityCheck 修正来自属性分', () => {
  const high = abilityCheck({ seedKey: 'ac_h', score: 18, dc: 10 });
  const low = abilityCheck({ seedKey: 'ac_l', score: 3, dc: 10 });
  assert.equal(high.mod, 4);
  assert.equal(low.mod, -4);
});

test('isValidCheck 校验边界', () => {
  assert.equal(isValidCheck({ dc: 15, ability: 'dex' }), true);
  assert.equal(isValidCheck({ dc: 0, ability: 'dex' }), false);
  assert.equal(isValidCheck({ dc: 41, ability: 'dex' }), false);
  assert.equal(isValidCheck({ dc: 15 }), false);
  assert.equal(isValidCheck(null), false);
  assert.equal(isValidCheck({ dc: 15, ability: '' }), false);
});
