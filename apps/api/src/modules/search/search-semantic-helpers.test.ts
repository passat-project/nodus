import { describe, expect, it } from 'vitest';

import { SEMANTIC_CONFIDENCE_GATE } from './search-rrf.js';
import { applySemanticCursor, combineRerankAndVectorScore } from './search-semantic-helpers.js';
import type { SearchResultRow } from './search.repository.js';

/**
 * Тесты гибридной калибровки `combineRerankAndVectorScore` (#1275):
 * спасение сильных русских синонимов `Qwen3-Embedding-4B`, отсечение шума/противоречий
 * и строгая монотонность (Парето-доминирование) по обеим осям без разрыва на `0.35`.
 */
describe('search-semantic-helpers (#1275): гибридная калибровка combineRerankAndVectorScore', () => {
  it('спасает сильные русские синонимы Qwen3-4B и отсекает шум, полу-шум и противоречия', () => {
    // Уверенный скор кросс-энкодера без сильного вектора остаётся без искажений.
    expect(combineRerankAndVectorScore(0.91, 0.4)).toBe(0.91);
    expect(combineRerankAndVectorScore(0.574, 0.66)).toBe(0.57);

    // Реальные русские синонимы без общих слов: реранкер даёт 0.003..0.09, вектор >= 0.54 → проходит gate.
    const strongSyn = combineRerankAndVectorScore(0.003, 0.65);
    expect(strongSyn).toBeGreaterThanOrEqual(SEMANTIC_CONFIDENCE_GATE);
    expect(strongSyn).toBeLessThan(0.85);

    // Tie-breaking кросс-энкодера сохраняется при равном векторном сходстве, потолок rescued <= 0.80.
    const higherRerank = combineRerankAndVectorScore(0.22, 0.62);
    const lowerRerank = combineRerankAndVectorScore(0.005, 0.62);
    expect(higherRerank).toBeGreaterThan(lowerRerank);
    expect(combineRerankAndVectorScore(0.34, 0.99)).toBeLessThanOrEqual(0.8);

    // Абсолютный шум (0.37) и корпоративный полу-шум (0.49) строго ниже 0.54 → отсекаются.
    expect(combineRerankAndVectorScore(0.004, 0.37)).toBeLessThan(SEMANTIC_CONFIDENCE_GATE);
    expect(combineRerankAndVectorScore(0.012, 0.49)).toBeLessThan(SEMANTIC_CONFIDENCE_GATE);

    // Явное противоречие реранкера (< 0.0005, logit < -7.6) НЕ спасается даже высоким косинусом.
    expect(combineRerankAndVectorScore(0.0002, 0.65)).toBe(0);

    // Защита от NaN / undefined / Infinity.
    expect(combineRerankAndVectorScore(Number.NaN, 0.7)).toBe(0);
    expect(combineRerankAndVectorScore(0.05, undefined)).toBe(0.05);
    expect(combineRerankAndVectorScore(0.05, Number.POSITIVE_INFINITY)).toBe(0.05);
  });

  it('сохраняет строгую монотонность на границе 0.35 и Парето-доминирование по обеим осям', () => {
    expect(combineRerankAndVectorScore(0.35, 0.82)).toBeGreaterThanOrEqual(
      combineRerankAndVectorScore(0.34, 0.82),
    );
    expect(combineRerankAndVectorScore(0.45, 0.75)).toBeGreaterThan(
      combineRerankAndVectorScore(0.003, 0.66),
    );
    // Точный хит (>= 0.80) не искажается даже при высоком косинусе.
    expect(combineRerankAndVectorScore(0.91, 0.75)).toBe(0.91);
  });
});

/** Создаёт минимальную строку выдачи для проверки keyset-курсора семантики (#1328). */
function makeSemanticRow(sourceId: string, createdAtIso: string): SearchResultRow {
  return {
    source_type: 'message',
    source_id: sourceId,
    title: 'т',
    body: 'б',
    payload: {},
    source_created_at: new Date(createdAtIso),
    author_id: null,
    participant_ids: [],
    score_int: 1000,
    exact_leg: false,
    fts_leg: false,
    trgm_leg: false,
    cp_leg: false,
    title_hit: false,
    body_hit: false,
    number_hit: false,
    recent_hit: false,
    body_headline: '',
  };
}

describe('applySemanticCursor (#1328): newest с микросекундным createdAtIso', () => {
  it('не теряет строки той же миллисекунды и соблюдает tiebreak по source_id', () => {
    const idA = '11111111-1111-4111-8111-111111111111';
    const idB = '22222222-2222-4222-8222-222222222222';
    const idOld = '33333333-3333-4333-8333-333333333333';
    const rows = [
      makeSemanticRow(idA, '2026-12-08T10:00:00.123Z'),
      makeSemanticRow(idB, '2026-12-08T10:00:00.123Z'),
      makeSemanticRow(idOld, '2026-12-08T09:59:59.000Z'),
    ];
    const page2 = applySemanticCursor(
      rows,
      { kind: 'newest', createdAtIso: '2026-12-08T10:00:00.123999Z', type: 'message', id: idA },
      'newest',
      10,
    );
    expect(page2.map((r) => r.source_id)).toEqual([idB, idOld]);
  });
});
