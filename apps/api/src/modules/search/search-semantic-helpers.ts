import type { SearchSort, SearchSourceType } from '@nodus/contracts';

import type { SearchCursor } from './search-query.sql.js';
import {
  calibrateRelevanceScore,
  resolveMatchSourceAndMeta,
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
          const delta = row.source_created_at.getTime() - cursor.createdAt.getTime();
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

/** Обогащает кандидатов калиброванным `relevanceScore`, метаданными совпадения и сниппетом. */
export function buildScoredSemanticEntries(
  resolved: readonly ResolvedSemanticCandidate[],
  rawScores: readonly number[],
  fileNames: ReadonlyMap<string, string>,
  query: string,
): RerankedCandidate<SearchResultRow>[] {
  return resolved.map((item, idx) => {
    const relevanceScore = calibrateRelevanceScore(rawScores[idx] ?? 0);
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
