import { describe, expect, it } from 'vitest';

import { isValidOrderKey, keyBetween, safeKeyBetween } from './fractional-index.js';

describe('keyBetween', () => {
  it('первый ключ пустой колонки — середина алфавита', () => {
    expect(keyBetween(null, null)).toBe('V');
  });

  it('ключ строго между соседями (байтовый порядок)', () => {
    const a = keyBetween(null, null);
    const b = keyBetween(a, null);
    const mid = keyBetween(a, b);
    expect(a < mid && mid < b).toBe(true);
  });

  it('много вставок в начало и между — порядок держится, без хвостовых нулей', () => {
    const keys: string[] = [keyBetween(null, null)];
    for (let i = 0; i < 200; i++) keys.unshift(keyBetween(null, keys[0]!));
    for (let i = 0; i < 200; i++) keys.splice(1, 0, keyBetween(keys[0]!, keys[1]!));
    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
    expect(keys.every((k) => !k.endsWith('0'))).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('неверный порядок соседей — ошибка', () => {
    expect(() => keyBetween('b', 'a')).toThrow();
  });
});

describe('safeKeyBetween и isValidOrderKey (#1448)', () => {
  it('распознаёт валидные и битые ключи порядка', () => {
    expect(isValidOrderKey('V')).toBe(true);
    expect(isValidOrderKey('a0000011')).toBe(true);
    expect(isValidOrderKey('a0000010')).toBe(false);
    expect(isValidOrderKey('')).toBe(false);
    expect(isValidOrderKey('a-1')).toBe(false);
  });

  it('вставляет строго перед импортированным ключом с хвостовым 0 без 500', () => {
    const k = safeKeyBetween(null, 'a0000010');
    expect(isValidOrderKey(k)).toBe(true);
    expect(k < 'a0000010').toBe(true);
  });

  it('вставляет строго между двумя импортированными ключами с хвостовым 0', () => {
    const k = safeKeyBetween('a0000010', 'a0000020');
    expect(isValidOrderKey(k)).toBe(true);
    expect('a0000010' < k && k < 'a0000020').toBe(true);
  });

  it('не падает на пустой строке, одних нулях, не-base62 и дублях before >= after', () => {
    for (const [before, after] of [
      [null, ''],
      [null, '0'],
      [null, '000'],
      ['', 'bad!key'],
      ['V', 'V'],
      ['z', 'a'],
      ['a0000010', null],
    ] as const) {
      const k = safeKeyBetween(before, after);
      expect(isValidOrderKey(k)).toBe(true);
    }
  });
});
