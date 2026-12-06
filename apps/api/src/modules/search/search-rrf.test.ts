import { describe, expect, it } from 'vitest';
import { SEARCH_SNIPPET_END, SEARCH_SNIPPET_START } from '@nodus/contracts';

import {
  applyConfidenceGate,
  buildRerankPassage,
  calibrateRelevanceScore,
  fuseCandidatesRrf,
  resolveMatchSourceAndMeta,
  SEMANTIC_CONFIDENCE_GATE,
  SEMANTIC_PASSAGE_MAX_CHARS,
  type VectorCandidateChunk,
} from './search-rrf.js';
import { combineRerankAndVectorScore } from './search-semantic-helpers.js';

const NOW = new Date('2026-12-05T10:00:00.000Z');
const OLDER = new Date('2026-11-01T10:00:00.000Z');

describe('search-rrf (#1252): RRF, калибровка, Confidence Gate и matchSource', () => {
  it('fuseCandidatesRrf объединяет лексику и векторы, сохраняет документы без векторов и даёт бонус пересечению', () => {
    const fused = fuseCandidatesRrf(
      [
        { sourceType: 'task', sourceId: 'id-lex-only' },
        { sourceType: 'kb_page', sourceId: 'id-both' },
      ],
      [
        { sourceType: 'kb_page', sourceId: 'id-both' },
        { sourceType: 'letter', sourceId: 'id-vec-only' },
      ],
      10,
    );

    // Документ из обеих ног (`id-both`) получает сумму двух RRF-вкладов и выходит на 1-е место.
    expect(fused[0]?.sourceId).toBe('id-both');
    expect(fused[0]?.rankLex).toBe(2);
    expect(fused[0]?.rankVec).toBe(1);
    // Документ без вектора (`id-lex-only`) сохранён с rankVec=null.
    const lexOnly = fused.find((c) => c.sourceId === 'id-lex-only');
    expect(lexOnly).toMatchObject({ rankLex: 1, rankVec: null });
    // Векторный документ без лексики (`id-vec-only`) сохранён с rankLex=null.
    const vecOnly = fused.find((c) => c.sourceId === 'id-vec-only');
    expect(vecOnly).toMatchObject({ rankLex: null, rankVec: 2 });
  });

  it('calibrateRelevanceScore округляет до 2 знаков, зажимает в [0.00, 0.99] и защищён от NaN', () => {
    expect(calibrateRelevanceScore(0.954)).toBe(0.95);
    expect(calibrateRelevanceScore(1.0)).toBe(0.99);
    expect(calibrateRelevanceScore(1.5)).toBe(0.99);
    expect(calibrateRelevanceScore(-0.2)).toBe(0);
    expect(calibrateRelevanceScore(Number.NaN)).toBe(0);
  });

  it('combineRerankAndVectorScore спасает сильные синонимы Qwen3-4B, но отсекает шум, полу-шум и противоречия (#1275)', () => {
    // Уверенный скор кросс-энкодера (>= 0.35) остаётся без искажений.
    expect(combineRerankAndVectorScore(0.91, 0.4)).toBe(0.91);
    expect(combineRerankAndVectorScore(0.574, 0.66)).toBe(0.57);

    // Реальные русские синонимы без общих слов: реранкер даёт 0.003..0.09, вектор >= 0.54 → проходит gate.
    const strongSyn = combineRerankAndVectorScore(0.003, 0.65);
    expect(strongSyn).toBeGreaterThanOrEqual(SEMANTIC_CONFIDENCE_GATE);
    expect(strongSyn).toBeLessThan(0.85);

    // Tie-breaking кросс-энкодера сохраняется при равном векторном сходстве, потолок <= 0.80.
    const higherRerank = combineRerankAndVectorScore(0.22, 0.62);
    const lowerRerank = combineRerankAndVectorScore(0.005, 0.62);
    expect(higherRerank).toBeGreaterThan(lowerRerank);
    expect(combineRerankAndVectorScore(0.34, 0.99)).toBeLessThanOrEqual(0.8);

    // Абсолютный шум (0.37) и корпоративный полу-шум (0.49) строго ниже 0.54 → отсекаются.
    expect(combineRerankAndVectorScore(0.004, 0.37)).toBeLessThan(SEMANTIC_CONFIDENCE_GATE);
    expect(combineRerankAndVectorScore(0.012, 0.49)).toBeLessThan(SEMANTIC_CONFIDENCE_GATE);

    // Явное противоречие реранкера (< 0.0005, logit < -7.6) НЕ спасается даже высоким косинусом.
    expect(combineRerankAndVectorScore(0.0002, 0.65)).toBe(0);

    // Защита от NaN / undefined.
    expect(combineRerankAndVectorScore(Number.NaN, 0.7)).toBe(0);
    expect(combineRerankAndVectorScore(0.05, undefined)).toBe(0.05);
  });

  it('buildRerankPassage чистит маркеры сниппета, использует лучший чанк и обрезает до 1050 знаков', () => {
    const chunk: VectorCandidateChunk = {
      sourceType: 'kb_page',
      sourceId: 'p-1',
      fileId: null,
      page: null,
      headingSlug: 'evak',
      headingPath: 'ПБ → Эвакуация',
      contextPrefix: '[БЗ · Регламент ПБ → Эвакуация]',
      content: 'Ширина эвакуационного выхода не менее 1,2 м.',
      similarity: 0.91,
      fileKind: null,
    };
    const withChunk = buildRerankPassage(
      { title: 'Регламент ПБ', body: 'тело', body_headline: '' },
      chunk,
    );
    expect(withChunk).toContain('[БЗ · Регламент ПБ → Эвакуация]');
    expect(withChunk).toContain('Ширина эвакуационного выхода');

    const withoutChunk = buildRerankPassage(
      {
        title: 'Задача ПП-12',
        body: 'Полный текст задачи',
        body_headline: `Согласовать ${SEARCH_SNIPPET_START}фундамент${SEARCH_SNIPPET_END} корпуса Б`,
      },
      undefined,
    );
    expect(withoutChunk).toContain('Задача ПП-12');
    expect(withoutChunk).toContain('Согласовать фундамент корпуса Б');
    expect(withoutChunk).not.toContain(SEARCH_SNIPPET_START);

    const longPassage = buildRerankPassage(
      { title: 'Длинный', body: 'А'.repeat(3_000), body_headline: '' },
      undefined,
    );
    expect(longPassage).toHaveLength(SEMANTIC_PASSAGE_MAX_CHARS);
    // Суррогатная пара эмодзи на границе `SEMANTIC_PASSAGE_MAX_CHARS` не рассекается (валидный UTF-16/JSON для rerank).
    const emojiPassage = buildRerankPassage(
      { title: 'Чат', body: '🔥'.repeat(700), body_headline: '' },
      undefined,
    );
    const lastCode = emojiPassage.charCodeAt(emojiPassage.length - 1);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
    expect(buildRerankPassage({ title: '', body: '', body_headline: '' }, undefined)).toBe('—');

    // Лексический хит по вложению (`[стр. 5]`) + текстовый `vecChunk` (без fileId) не ослепляет реранкер (#1269).
    const attPassage = buildRerankPassage(
      {
        title: '',
        body: 'тело',
        body_headline: `[стр. 5] ${SEARCH_SNIPPET_START}договор${SEARCH_SNIPPET_END} подряда`,
      },
      { ...chunk, sourceType: 'message', fileId: null, content: 'Иванов: скинул файл' },
    );
    expect(attPassage).toContain('[стр. 5] договор подряда');
    expect(attPassage).toContain('Иванов: скинул файл');
  });

  it('applyConfidenceGate отсекает векторный шум < 0.35 без rankLex, но оставляет лексические и >= 0.35', () => {
    const items = [
      {
        item: 'noise',
        sourceType: 'kb_page' as const,
        sourceId: '1',
        sourceCreatedAt: NOW,
        rankLex: null,
        rrfScore: 0.015,
        relevanceScore: 0.21,
      },
      {
        item: 'lex-low',
        sourceType: 'task' as const,
        sourceId: '2',
        sourceCreatedAt: OLDER,
        rankLex: 1,
        rrfScore: 0.016,
        relevanceScore: 0.28,
      },
      {
        item: 'vec-good',
        sourceType: 'letter' as const,
        sourceId: '3',
        sourceCreatedAt: NOW,
        rankLex: null,
        rrfScore: 0.014,
        relevanceScore: 0.87,
      },
    ];

    const byRel = applyConfidenceGate(items, 'relevance');
    expect(byRel.map((x) => x.item)).toEqual(['vec-good', 'lex-low']);

    // При `sort: 'newest'` и равном `sourceCreatedAt` порядок строго `(sourceType ASC, sourceId ASC)` без `relevanceScore` (I7).
    const sameTime = applyConfidenceGate(
      [
        {
          item: 'task-high',
          sourceType: 'task' as const,
          sourceId: 'b',
          sourceCreatedAt: NOW,
          rankLex: 1,
          rrfScore: 0.02,
          relevanceScore: 0.99,
        },
        {
          item: 'kb-low',
          sourceType: 'kb_page' as const,
          sourceId: 'a',
          sourceCreatedAt: NOW,
          rankLex: 1,
          rrfScore: 0.01,
          relevanceScore: 0.5,
        },
      ],
      'newest',
    );
    expect(sameTime.map((x) => x.item)).toEqual(['kb-low', 'task-high']);
  });

  it('resolveMatchSourceAndMeta корректно определяет attachment_pdf, attachment_image, kb_section, voice, title, body и semantic', () => {
    const fileNames = new Map([['f-1', 'смета.pdf']]);
    const pdfChunk: VectorCandidateChunk = {
      sourceType: 'letter',
      sourceId: 'l-1',
      fileId: 'f-1',
      page: 14,
      headingSlug: null,
      headingPath: null,
      contextPrefix: '[Письмо · смета.pdf · стр. 14/20]',
      content: 'Итоговая смета',
      similarity: 0.9,
      fileKind: 'pdf',
    };
    expect(
      resolveMatchSourceAndMeta(
        {
          source_type: 'letter',
          payload: {},
          title_hit: false,
          body_hit: false,
          body_headline: '',
        },
        { vecChunk: pdfChunk, rankLex: null, fileNames },
      ),
    ).toEqual({
      matchSource: 'attachment_pdf',
      matchMeta: { page: 14, fileName: 'смета.pdf' },
    });

    const imgChunk: VectorCandidateChunk = {
      ...pdfChunk,
      fileKind: 'image',
      contextPrefix: '[Скриншот · штамп.png · Чат]',
    };
    expect(
      resolveMatchSourceAndMeta(
        {
          source_type: 'message',
          payload: {},
          title_hit: false,
          body_hit: false,
          body_headline: '',
        },
        { vecChunk: imgChunk, rankLex: null },
      ),
    ).toEqual({ matchSource: 'attachment_image' });

    const kbChunk: VectorCandidateChunk = {
      ...pdfChunk,
      sourceType: 'kb_page',
      fileId: null,
      page: null,
      headingSlug: 'vykhody',
      headingPath: 'ПБ → Выходы',
      fileKind: null,
    };
    expect(
      resolveMatchSourceAndMeta(
        {
          source_type: 'kb_page',
          payload: {},
          title_hit: false,
          body_hit: false,
          body_headline: '',
        },
        { vecChunk: kbChunk, rankLex: null },
      ),
    ).toEqual({
      matchSource: 'kb_section',
      matchMeta: { headingSlug: 'vykhody', headingTitle: 'Выходы' },
    });

    // Если у статьи БЗ лексический сниппет уже указал `[стр. 5]`, `kb_section` НЕ перебивает вложение (#1269).
    expect(
      resolveMatchSourceAndMeta(
        {
          source_type: 'kb_page',
          payload: {},
          title_hit: false,
          body_hit: true,
          body_headline: '[стр. 5] Совпадение внутри PDF-приложения',
        },
        { vecChunk: kbChunk, rankLex: 1 },
      ),
    ).toEqual({ matchSource: 'attachment_pdf', matchMeta: { page: 5 } });

    // Голосовое, найденное в `mode=semantic` по смыслу (vecChunk без fileId, rankLex=null), получает `'voice'`.
    const voiceChunk: VectorCandidateChunk = {
      ...kbChunk,
      sourceType: 'message',
      headingSlug: null,
      headingPath: null,
    };
    expect(
      resolveMatchSourceAndMeta(
        {
          source_type: 'message',
          payload: { hasVoiceTranscript: true },
          title_hit: false,
          body_hit: false,
          body_headline: '',
        },
        { vecChunk: voiceChunk, rankLex: null },
      ),
    ).toEqual({ matchSource: 'voice' });

    // Режим instant: парсинг `[стр. 7]` и `[скриншот]` из `body_headline` + голосовое в payload.
    expect(
      resolveMatchSourceAndMeta({
        source_type: 'letter',
        payload: {},
        title_hit: false,
        body_hit: true,
        body_headline: '[стр. 7] Текст скана',
      }),
    ).toEqual({ matchSource: 'attachment_pdf', matchMeta: { page: 7 } });

    expect(
      resolveMatchSourceAndMeta({
        source_type: 'message',
        payload: { hasVoiceTranscript: true },
        title_hit: false,
        body_hit: true,
        body_headline: 'Расшифровка голосового',
      }),
    ).toEqual({ matchSource: 'voice' });

    expect(
      resolveMatchSourceAndMeta({
        source_type: 'task',
        payload: {},
        title_hit: true,
        body_hit: false,
        body_headline: '',
      }),
    ).toEqual({ matchSource: 'title' });
  });
});
