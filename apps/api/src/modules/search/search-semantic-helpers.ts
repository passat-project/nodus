import type { SearchSort, SearchSourceType } from '@nodus/contracts';

import type { SearchCursor } from './search-query.sql.js';
import {
  calibrateRelevanceScore,
  docKeyOf,
  resolveMatchSourceAndMeta,
  SEMANTIC_CONFIDENCE_GATE,
  type RerankedCandidate,
  type RrfFusedCandidate,
  type VectorCandidateChunk,
} from './search-rrf.js';
import type { SemanticDocRawRow } from './search-semantic.sql.js';
import type { SearchCountRow, SearchResultRow } from './search.repository.js';
import { snippetAround } from './search-text.js';

/** Слитый кандидат с загруженной строкой документа и опциональным векторным чанком. */
export interface ResolvedSemanticCandidate {
  entry: RrfFusedCandidate;
  row: SearchResultRow;
  vecChunk: VectorCandidateChunk | undefined;
}

/**
 * Чистые вспомогательные функции гибридного поиска `mode=semantic` (#1252):
 * преобразование векторных строк `search_documents`, keyset-пагинация и расчёт фасетов.
 */

/** Преобразует строку `search_documents` (из векторной ветки) в `SearchResultRow`. */
export function semanticDocToResultRow(
  raw: SemanticDocRawRow,
  vecChunk: VectorCandidateChunk | undefined,
  query: string,
): SearchResultRow {
  return {
    source_type: raw.source_type,
    source_id: raw.source_id,
    title: raw.title,
    body: raw.body,
    payload: raw.payload,
    source_created_at: raw.source_created_at,
    author_id: raw.author_id,
    participant_ids: raw.participant_ids,
    score_int: 0,
    exact_leg: false,
    fts_leg: false,
    trgm_leg: false,
    cp_leg: false,
    title_hit: false,
    body_hit: false,
    number_hit: false,
    recent_hit: raw.recent_hit,
    body_headline: vecChunk ? snippetAround(vecChunk.content, query) : '',
  };
}

/** Применяет keyset-курсор к отсортированному списку семантических результатов (≤ 25 строк, I7). */
export function applySemanticCursor(
  rows: readonly SearchResultRow[],
  cursor: SearchCursor | null,
  sort: SearchSort,
  limit: number,
): SearchResultRow[] {
  const after = cursor
    ? rows.filter((row) => {
        if (sort === 'newest' && cursor.kind === 'newest') {
          // Курсор — точный ISO из БД (мкс, #1328); строки в памяти — Date
          // (мс): обе стороны грубее, но сравнение самосогласованное, при
          // равенстве срабатывает tiebreak (type, id) — потерь нет.
          const delta = row.source_created_at.getTime() - Date.parse(cursor.createdAtIso);
          if (delta !== 0) return delta < 0;
          return (
            row.source_type > cursor.type ||
            (row.source_type === cursor.type && row.source_id > cursor.id)
          );
        }
        if (cursor.kind === 'relevance') {
          if (row.score_int !== cursor.scoreInt) return row.score_int < cursor.scoreInt;
          return (
            row.source_type > cursor.type ||
            (row.source_type === cursor.type && row.source_id > cursor.id)
          );
        }
        return true;
      })
    : rows;
  return after.slice(0, limit + 1);
}

/** Считает фасеты согласованно с отфильтрованной семантической выдачей без утечек чужих записей. */
export function buildSemanticFacetCounts(
  enabledTypes: readonly SearchSourceType[],
  selectedTypes: readonly SearchSourceType[],
  gatedRows: readonly SearchResultRow[],
  lexCounts: readonly SearchCountRow[],
): Record<string, number> {
  const selectedSet = new Set(selectedTypes);
  const gatedByType = new Map<SearchSourceType, number>();
  for (const row of gatedRows) {
    gatedByType.set(row.source_type, (gatedByType.get(row.source_type) ?? 0) + 1);
  }
  const lexByType = new Map(lexCounts.map((row) => [row.source_type, row.cnt]));

  return Object.fromEntries(
    enabledTypes.map((type) => [
      type,
      selectedSet.has(type) ? (gatedByType.get(type) ?? 0) : (lexByType.get(type) ?? 0),
    ]),
  );
}

/** Минимальное косинусное сходство `Qwen3-Embedding-4B` для спасения синонима без общих слов (#1275). */
export const SEMANTIC_VEC_RESCUE_MIN_SIM = 0.54;
/** Верхняя граница линейной шкалы векторного спасения `Qwen3-Embedding-4B` (#1275). */
export const SEMANTIC_VEC_RESCUE_FULL_SIM = 0.82;
/** Минимальный скор `bge-reranker-v2-m3` (`sigmoid`, ~logit > -7.6) для допуска векторного спасения: отсекает явный мусор (#1275). */
export const SEMANTIC_VEC_RESCUE_MIN_RERANK = 0.0005;

/**
 * Объединяет скор кросс-энкодера `bge-reranker-v2-m3` и косинусное сходство би-энкодера
 * `Qwen3-Embedding-4B` (#1275):
 * - монотонно по обеим осям (`rerankRaw` и `vecSimilarity`) без разрыва на границе `0.35`:
 *   при сильном векторном сигнале (`similarity >= 0.54` и `rerankRaw >= 0.0005`) вычисляет
 *   компенсирующую оценку `rescued ∈ [0.35, 0.80]` и берёт `Math.max(safeRerank, rescued)` —
 *   это спасает русские синонимы без общих слов и сохраняет Парето-порядок реранкера, не искажая
 *   точные хиты (`>= 0.80`) и документы без сильного вектора (`< 0.54`);
 * - шум и полу-шум (`similarity < 0.54`) и явные противоречия (`rerankRaw < 0.0005`) отсекаются.
 */
export function combineRerankAndVectorScore(rerankRaw: number, vecSimilarity?: number): number {
  const safeRerank = Number.isFinite(rerankRaw) ? rerankRaw : 0;
  if (
    vecSimilarity !== undefined &&
    Number.isFinite(vecSimilarity) &&
    vecSimilarity >= SEMANTIC_VEC_RESCUE_MIN_SIM &&
    safeRerank >= SEMANTIC_VEC_RESCUE_MIN_RERANK
  ) {
    const normalized = Math.min(
      1,
      (vecSimilarity - SEMANTIC_VEC_RESCUE_MIN_SIM) /
        (SEMANTIC_VEC_RESCUE_FULL_SIM - SEMANTIC_VEC_RESCUE_MIN_SIM),
    );
    const rescued = SEMANTIC_CONFIDENCE_GATE + normalized * 0.4 + Math.min(0.05, safeRerank * 0.15);
    return calibrateRelevanceScore(Math.max(safeRerank, rescued));
  }
  return calibrateRelevanceScore(safeRerank);
}

/** Обогащает кандидатов гибридно калиброванным `relevanceScore`, метаданными совпадения и сниппетом (#1252, #1275). */
export function buildScoredSemanticEntries(
  resolved: readonly ResolvedSemanticCandidate[],
  rawScores: readonly number[],
  fileNames: ReadonlyMap<string, string>,
  query: string,
): RerankedCandidate<SearchResultRow>[] {
  return resolved.map((item, idx) => {
    const relevanceScore = combineRerankAndVectorScore(
      rawScores[idx] ?? 0,
      item.vecChunk?.similarity,
    );
    const { matchSource, matchMeta } = resolveMatchSourceAndMeta(item.row, {
      vecChunk: item.vecChunk,
      rankLex: item.entry.rankLex,
      fileNames,
    });
    const isAttachmentMatch =
      matchSource === 'attachment_pdf' || matchSource === 'attachment_image';
    // Перезаписываем сниппет текстом чанка вложения только когда сам `vecChunk` относится к файлу (`fileId !== null`, #1269).
    const headline =
      isAttachmentMatch && item.vecChunk?.fileId
        ? snippetAround(item.vecChunk.content, query)
        : item.row.body_headline.trim() !== ''
          ? item.row.body_headline
          : item.vecChunk
            ? snippetAround(item.vecChunk.content, query)
            : item.row.body_headline;
    const enrichedRow: SearchResultRow = {
      ...item.row,
      score_int: Math.round(relevanceScore * 100_000),
      relevance_score: relevanceScore,
      ...(matchSource ? { match_source: matchSource } : {}),
      ...(matchMeta ? { match_meta: matchMeta } : {}),
      body_headline: headline,
    };
    return {
      item: enrichedRow,
      sourceType: item.row.source_type,
      sourceId: item.row.source_id,
      sourceCreatedAt: item.row.source_created_at,
      rankLex: item.entry.rankLex,
      rrfScore: item.entry.rrfScore,
      relevanceScore,
    };
  });
}

/** Склеивает лексические строки и догруженные векторные документы в отфильтрованный список кандидатов для реранка. */
export function resolveHydratedSemanticCandidates(
  fused: readonly RrfFusedCandidate[],
  lexByKey: ReadonlyMap<string, SearchResultRow>,
  fetchedDocs: readonly SemanticDocRawRow[],
  vecByKey: ReadonlyMap<string, VectorCandidateChunk>,
  query: string,
): ResolvedSemanticCandidate[] {
  const docByKey = new Map<string, SearchResultRow>(lexByKey);
  for (const raw of fetchedDocs) {
    const key = docKeyOf(raw.source_type, raw.source_id);
    if (!docByKey.has(key)) {
      docByKey.set(key, semanticDocToResultRow(raw, vecByKey.get(key), query));
    }
  }
  return fused
    .map((entry) => ({
      entry,
      row: docByKey.get(entry.key),
      vecChunk: vecByKey.get(entry.key),
    }))
    .filter((item): item is ResolvedSemanticCandidate => item.row !== undefined);
}

/** Собирает ключи недостающих документов и уникальные `fileId` чанков для догрузки перед реранком. */
export function collectHydrationRefs(
  fused: readonly RrfFusedCandidate[],
  lexByKey: ReadonlyMap<string, SearchResultRow>,
  vecByKey: ReadonlyMap<string, VectorCandidateChunk>,
): { missingKeys: { sourceType: SearchSourceType; sourceId: string }[]; fileIds: string[] } {
  const missingKeys = fused
    .filter((entry) => !lexByKey.has(entry.key))
    .map((entry) => ({ sourceType: entry.sourceType, sourceId: entry.sourceId }));
  const fileIds = [
    ...new Set(
      fused
        .map((entry) => vecByKey.get(entry.key)?.fileId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  return { missingKeys, fileIds };
}
