import { Inject, Injectable, Optional } from '@nestjs/common';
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
import type { SearchSqlParams } from './search-query.sql.js';
import {
  applySemanticCursor,
  buildSemanticFacetCounts,
  semanticDocToResultRow,
} from './search-semantic-helpers.js';
import type { SemanticDocRawRow } from './search-semantic.sql.js';
import {
  SearchRepository,
  type SearchCountRow,
  type SearchResultRow,
} from './search.repository.js';
import { snippetAround } from './search-text.js';

/** Короткий интерактивный таймаут эмбеддинга запроса (мс; отдельно от 15 с батч-индексации). */
const SEMANTIC_EMBED_QUERY_TIMEOUT_MS = 2_500;
/** Короткий интерактивный таймаут кросс-энкодера в горячем пути Ctrl+K (мс). */
const SEMANTIC_RERANK_TIMEOUT_MS = 3_000;
/** Максимум одновременных семантических запросов на процесс (защита GPU GTX 1660 Ti от DoS). */
const MAX_CONCURRENT_SEMANTIC = 6;
/** Максимум одновременных семантических запросов от одного пользователя. */
const MAX_CONCURRENT_SEMANTIC_PER_USER = 2;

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
 * 1. Ограничивает параллелизм на GPU (concurrency cap) и слушает `AbortSignal` клиента;
 * 2. Параллельно: лексический топ-40 (`SearchRepository`, включая сущности без векторов) +
 *    векторный топ-40 (`search_chunks` с HNSW `iterative_scan = relaxed_order` и `ef_search = 100`),
 *    оба с единым `pre-filter` видимости и жёстким исключением `doc.confidential = false` (ADR-0050);
 * 3. Слияние RRF (`k = 60`) → топ-25 → кросс-энкодер `BAAI/bge-reranker-v2-m3` по живому тексту;
 * 4. Калибровка `relevanceScore ∈ [0.00, 0.99]` + Confidence Gate (`< 0.35` без `rankLex`);
 * 5. При любом сбое/таймауте/перегрузке — мягкий возврат `{ degraded: true }` (fallback на `instant`).
 */
@Injectable()
export class SearchSemanticService {
  private activeTotal = 0;
  private readonly activeByUser = new Map<string, number>();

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
  async search(
    params: SearchSqlParams,
    externalSignal?: AbortSignal,
  ): Promise<SemanticSearchOutcome> {
    if (!this.isAvailable() || externalSignal?.aborted) return { degraded: true };
    if (!this.tryAcquireSlot(params.actorId)) {
      this.logger.warn(
        { stage: 'concurrency', activeTotal: this.activeTotal },
        'Семантический поиск деградировал в instant (превышен лимит параллельных GPU-запросов)',
      );
      return { degraded: true };
    }

    const controller = new AbortController();
    const onExternalAbort = (): void => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      return await this.runPipeline(params, controller);
    } finally {
      controller.abort();
      externalSignal?.removeEventListener('abort', onExternalAbort);
      this.releaseSlot(params.actorId);
    }
  }

  /** Захватывает слот параллелизма на GPU (общий и на пользователя). */
  private tryAcquireSlot(actorId: string): boolean {
    const userActive = this.activeByUser.get(actorId) ?? 0;
    if (
      this.activeTotal >= MAX_CONCURRENT_SEMANTIC ||
      userActive >= MAX_CONCURRENT_SEMANTIC_PER_USER
    ) {
      return false;
    }
    this.activeTotal += 1;
    this.activeByUser.set(actorId, userActive + 1);
    return true;
  }

  /** Освобождает ранее захваченный слот параллелизма. */
  private releaseSlot(actorId: string): void {
    this.activeTotal = Math.max(0, this.activeTotal - 1);
    const prev = this.activeByUser.get(actorId) ?? 0;
    if (prev <= 1) {
      this.activeByUser.delete(actorId);
    } else {
      this.activeByUser.set(actorId, prev - 1);
    }
  }

  /** Основной конвейер гибридного поиска под защитой `AbortController` и слота GPU. */
  private async runPipeline(
    params: SearchSqlParams,
    controller: AbortController,
  ): Promise<SemanticSearchOutcome> {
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
        this.runVectorLeg(semanticSqlParams, controller.signal),
      ]);
      lexRows = lexPage.rows.slice(0, SEMANTIC_LEX_TOP_K);
      lexCounts = lexPage.counts;
      vecChunks = vectorHits;
    } catch (error) {
      controller.abort();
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

    let fetchedDocs: SemanticDocRawRow[];
    let fileRefs: { id: string; name: string }[];
    try {
      [fetchedDocs, fileRefs] = await Promise.all([
        this.repo.findSemanticDocsByKeys(semanticSqlParams, missingKeys),
        fileIds.length > 0 && this.files ? this.files.refs(fileIds).catch(() => []) : [],
      ]);
    } catch (error) {
      this.logger.warn(
        { err: error, stage: 'hydrate' },
        'Семантический поиск деградировал в instant (ошибка догрузки документов)',
      );
      return { degraded: true };
    }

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
      if (controller.signal.aborted) throw new Error('Semantic search aborted');
      const passages = resolved.map((item) => buildRerankPassage(item.row, item.vecChunk));
      const rerankSignal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(SEMANTIC_RERANK_TIMEOUT_MS),
      ]);
      rawScores = await this.reranker.rerank(params.q, passages, rerankSignal);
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

    const gatedItems = applyConfidenceGate(scored, params.sort).map((entry) => entry.item);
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

  /** Считает эмбеддинг запроса (с коротким интерактивным таймаутом) и выполняет HNSW-поиск. */
  private async runVectorLeg(
    params: SearchSqlParams,
    signal: AbortSignal,
  ): Promise<VectorCandidateChunk[]> {
    const embedSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(SEMANTIC_EMBED_QUERY_TIMEOUT_MS),
    ]);
    const queryVector = await this.embeddings.embedQuery(params.q, embedSignal);
    if (signal.aborted) throw new Error('Semantic search aborted');
    return this.repo.findVectorCandidates(params, {
      queryVector,
      embeddingModel: this.embeddings.modelName(),
      docLimit: SEMANTIC_VEC_TOP_K,
    });
  }
}
