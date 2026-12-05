import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SearchSort, SearchSourceType } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../core/ports/embedding-provider.port.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../core/ports/file-object-reader.port.js';
import {
  RERANKER_PROVIDER,
  type RerankerProvider,
} from '../../core/ports/reranker-provider.port.js';
import {
  applyConfidenceGate,
  buildRerankPassage,
  calibrateRelevanceScore,
  docKeyOf,
  fuseCandidatesRrf,
  resolveMatchSourceAndMeta,
  SEMANTIC_LEX_TOP_K,
  SEMANTIC_RERANK_TOP_N,
  SEMANTIC_VEC_TOP_K,
  type SearchDocKey,
  type VectorCandidateChunk,
} from './search-rrf.js';
import type { SearchCursor, SearchSqlParams } from './search-query.sql.js';
import type { SemanticDocRawRow } from './search-semantic.sql.js';
import {
  SearchRepository,
  type SearchCountRow,
  type SearchResultRow,
} from './search.repository.js';
import { snippetAround } from './search-text.js';

/** Результат выполнения гибридного поиска `mode=semantic`. */
export type SemanticSearchOutcome =
  | { degraded: true }
  | {
      degraded: false;
      rows: SearchResultRow[];
      total: number;
      facetCounts: Record<string, number>;
    };

/**
 * Движок гибридного смыслового поиска `mode=semantic` (#1252, ADR-0052, ADR-0062):
 * 1. Параллельно: лексический топ-40 (`SearchRepository`, включая сущности без векторов) +
 *    векторный топ-40 (`search_chunks` с HNSW `iterative_scan = relaxed_order` и `ef_search = 100`),
 *    оба с единым `pre-filter` видимости и жёстким исключением `doc.confidential = false` (ADR-0050);
 * 2. Слияние RRF (`k = 60`) → топ-25 уникальных кандидатов;
 * 3. Кросс-энкодер `BAAI/bge-reranker-v2-m3` по живому тексту (≤ 1 500 знаков) топ-25;
 * 4. Калибровка `relevanceScore ∈ [0.00, 0.99]` + Confidence Gate (`< 0.35` без `rankLex`);
 * 5. При сбое/таймауте `embed` или `rerank` — мягкий возврат `{ degraded: true }` (fallback на `instant`).
 */
@Injectable()
export class SearchSemanticService {
  constructor(
    private readonly repo: SearchRepository,
    @Inject(EMBEDDING_PROVIDER) private readonly embeddings: EmbeddingProvider,
    @Inject(RERANKER_PROVIDER) private readonly reranker: RerankerProvider,
    private readonly logger: PinoLogger,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly files?: FileObjectReader,
  ) {
    this.logger.setContext(SearchSemanticService.name);
  }

  /** Включён ли локальный стек умного поиска (оба провайдера активны). */
  isAvailable(): boolean {
    return this.embeddings.isAvailable() && this.reranker.isAvailable();
  }

  /** Выполняет гибридный конвейер `FTS + pgvector → RRF → rerank → Confidence Gate`. */
  async search(params: SearchSqlParams): Promise<SemanticSearchOutcome> {
    if (!this.isAvailable()) return { degraded: true };

    const semanticSqlParams: SearchSqlParams = {
      ...params,
      excludeConfidential: true,
      cursor: null,
      sort: 'relevance',
      limit: SEMANTIC_LEX_TOP_K,
    };

    let lexRows: SearchResultRow[];
    let lexCounts: SearchCountRow[];
    let vecChunks: VectorCandidateChunk[];
    try {
      const [lexPage, vectorHits] = await Promise.all([
        this.repo.search(semanticSqlParams),
        this.runVectorLeg(semanticSqlParams),
      ]);
      lexRows = lexPage.rows.slice(0, SEMANTIC_LEX_TOP_K);
      lexCounts = lexPage.counts;
      vecChunks = vectorHits;
    } catch (error) {
      // В логи пишется только причина деградации — текст поискового запроса не логируется.
      this.logger.warn(
        { err: error, stage: 'retrieve' },
        'Семантический поиск деградировал в instant (ошибка эмбеддера или векторной ветки)',
      );
      return { degraded: true };
    }

    const lexByKey = new Map(lexRows.map((row) => [docKeyOf(row.source_type, row.source_id), row]));
    const vecByKey = new Map(
      vecChunks.map((chunk) => [docKeyOf(chunk.sourceType, chunk.sourceId), chunk]),
    );
    const fused = fuseCandidatesRrf(
      lexRows.map((row) => ({ sourceType: row.source_type, sourceId: row.source_id })),
      vecChunks.map((chunk) => ({ sourceType: chunk.sourceType, sourceId: chunk.sourceId })),
      SEMANTIC_RERANK_TOP_N,
    );
    if (fused.length === 0) {
      return {
        degraded: false,
        rows: [],
        total: 0,
        facetCounts: buildSemanticFacetCounts(params.enabledTypes, params.types, [], lexCounts),
      };
    }

    const missingKeys: SearchDocKey[] = fused
      .filter((entry) => !lexByKey.has(entry.key))
      .map((entry) => ({ sourceType: entry.sourceType, sourceId: entry.sourceId }));
    const fileIds = [
      ...new Set(
        fused
          .map((entry) => vecByKey.get(entry.key)?.fileId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];

    const [fetchedDocs, fileRefs] = await Promise.all([
      this.repo.findSemanticDocsByKeys(semanticSqlParams, missingKeys),
      fileIds.length > 0 && this.files ? this.files.refs(fileIds).catch(() => []) : [],
    ]);
    const docByKey = new Map<string, SearchResultRow>(lexByKey);
    for (const raw of fetchedDocs) {
      const key = docKeyOf(raw.source_type, raw.source_id);
      if (!docByKey.has(key)) {
        docByKey.set(key, semanticDocToResultRow(raw, vecByKey.get(key), params.q));
      }
    }

    const fileNames = new Map(fileRefs.map((ref) => [ref.id, ref.name]));
    const resolved = fused
      .map((entry) => ({
        entry,
        row: docByKey.get(entry.key),
        vecChunk: vecByKey.get(entry.key),
      }))
      .filter(
        (
          item,
        ): item is {
          entry: (typeof fused)[number];
          row: SearchResultRow;
          vecChunk: VectorCandidateChunk | undefined;
        } => item.row !== undefined,
      );
    if (resolved.length === 0) {
      return {
        degraded: false,
        rows: [],
        total: 0,
        facetCounts: buildSemanticFacetCounts(params.enabledTypes, params.types, [], lexCounts),
      };
    }

    let rawScores: number[];
    try {
      const passages = resolved.map((item) => buildRerankPassage(item.row, item.vecChunk));
      rawScores = await this.reranker.rerank(params.q, passages);
      if (rawScores.length !== resolved.length) {
        throw new Error(
          `Reranker returned ${rawScores.length} scores for ${resolved.length} candidates`,
        );
      }
    } catch (error) {
      this.logger.warn(
        { err: error, stage: 'rerank' },
        'Семантический поиск деградировал в instant (ошибка кросс-энкодера реранкера)',
      );
      return { degraded: true };
    }

    const scored = resolved.map((item, idx) => {
      const relevanceScore = calibrateRelevanceScore(rawScores[idx] ?? 0);
      const { matchSource, matchMeta } = resolveMatchSourceAndMeta(item.row, {
        vecChunk: item.vecChunk,
        rankLex: item.entry.rankLex,
        fileNames,
      });
      const enrichedRow: SearchResultRow = {
        ...item.row,
        score_int: Math.round(relevanceScore * 100_000),
        relevance_score: relevanceScore,
        ...(matchSource ? { match_source: matchSource } : {}),
        ...(matchMeta ? { match_meta: matchMeta } : {}),
        body_headline:
          item.row.body_headline.trim() !== ''
            ? item.row.body_headline
            : item.vecChunk
              ? snippetAround(item.vecChunk.content, params.q)
              : item.row.body_headline,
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

    const gated = applyConfidenceGate(scored, params.sort);
    const gatedItems = gated.map((entry) => entry.item);
    return {
      degraded: false,
      rows: applySemanticCursor(gatedItems, params.cursor, params.sort, params.limit),
      total: gatedItems.length,
      facetCounts: buildSemanticFacetCounts(
        params.enabledTypes,
        params.types,
        gatedItems,
        lexCounts,
      ),
    };
  }

  /** Считает эмбеддинг запроса (`Instruct:` префикс) и выполняет HNSW-поиск через `SearchRepository`. */
  private async runVectorLeg(params: SearchSqlParams): Promise<VectorCandidateChunk[]> {
    const queryVector = await this.embeddings.embedQuery(params.q);
    return this.repo.findVectorCandidates(params, {
      queryVector,
      embeddingModel: this.embeddings.modelName(),
      docLimit: SEMANTIC_VEC_TOP_K,
    });
  }
}

/** Преобразует строку `search_documents` (из векторной ветки) в `SearchResultRow`. */
function semanticDocToResultRow(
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

/** Применяет keyset-курсор к отсортированному списку семантических результатов (≤ 25 строк). */
function applySemanticCursor(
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
function buildSemanticFacetCounts(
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
