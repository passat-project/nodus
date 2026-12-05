import { describe, expect, it } from 'vitest';

import {
  normalizeRerankScore,
  sigmoid,
  toPgVectorLiteral,
  truncateAndNormalizeVector,
} from './vector-math.js';

describe('vector-math (#1251)', () => {
  it('truncateAndNormalizeVector выполняет Matryoshka-обрезку и точную L2-нормализацию', () => {
    const vec = truncateAndNormalizeVector([3, 4, 999, -500], 2);
    expect(vec).toHaveLength(2);
    expect(vec[0]).toBeCloseTo(0.6, 6);
    expect(vec[1]).toBeCloseTo(0.8, 6);
    const norm = Math.sqrt(vec[0]! ** 2 + vec[1]! ** 2);
    expect(norm).toBeCloseTo(1, 6);
  });

  it('truncateAndNormalizeVector отвергает слишком короткий, нулевой или NaN-вектор', () => {
    expect(() => truncateAndNormalizeVector([1, 2], 4)).toThrow(/меньше ожидаемой/);
    expect(() => truncateAndNormalizeVector([0, 0, 0], 3)).toThrow(/Нулевая L2-норма/);
    expect(() => truncateAndNormalizeVector([1, Number.NaN], 2)).toThrow(/Невалидный компонент/);
  });

  it('sigmoid и normalizeRerankScore устойчиво калибруют сырые логиты bge-reranker в [0, 1]', () => {
    expect(sigmoid(0)).toBeCloseTo(0.5, 6);
    expect(sigmoid(7.7)).toBeGreaterThan(0.999);
    expect(sigmoid(-11)).toBeLessThan(0.0001);
    expect(sigmoid(1000)).toBe(1);
    expect(sigmoid(-1000)).toBe(0);
    expect(normalizeRerankScore(2.2, 'logit')).toBeCloseTo(0.900249, 4);
    expect(normalizeRerankScore(1.5, 'probability')).toBe(1);
    expect(normalizeRerankScore(-0.4, 'probability')).toBe(0);
  });

  it('toPgVectorLiteral безопасно сериализует конечные числа и отклоняет NaN/пустой массив', () => {
    expect(toPgVectorLiteral([0.6, -0.8])).toBe('[0.6,-0.8]');
    expect(() => toPgVectorLiteral([])).toThrow(/Пустой вектор/);
    expect(() => toPgVectorLiteral([Number.POSITIVE_INFINITY])).toThrow(/Неконечное/);
  });
});
