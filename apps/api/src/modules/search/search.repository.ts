import { Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { ErrorCode, type EntityMentionKind, type SearchSourceType } from '@nodus/contracts';

import { toPgVectorLiteral } from '../../core/ai-search/vector-math.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import {
  DEFAULT_HNSW_EF_SEARCH,
  DEFAULT_HNSW_MAX_SCAN_TUPLES,
} from './chunks/search-chunks.repository.js';
import { buildPrefixTsQueryParts } from './search-compound-tokens.js';
import {
  buildConversationSubstringCountSql,
  buildConversationSubstringPageSql,
  extractConversationSubstringTokens,
} from './search-query-conversation-substring.sql.js';
import { buildCountsSql, buildPageSql, type SearchSqlParams } from './search-query.sql.js';
import { buildExactTsqExpr, buildTsqExpr } from './search-query-tsq.sql.js';
import type { SearchDocKey, VectorCandidateChunk } from './search-rrf.js';
import {
  buildSemanticDocsByKeysSql,
  buildVectorCandidatesSql,
  mapVectorCandidateRows,
  type SemanticDocRawRow,
  type VectorCandidateRawRow,
} from './search-semantic.sql.js';
import {
  resolveScopedAttachmentFileIds,
  runAttachmentTrgmFallback,
} from './search-repository-attachments.helper.js';
import {
  buildMentionSuggestionsSql,
  buildVisibleFileContextsSql,
  filterFileParentTypes,
  type VisibleFileContextRow,
} from './search-repository-queries.sql.js';
import {
  isStatementTimeout,
  type SearchCountRow,
  type SearchResultPage,
  type SearchResultRow,
  type SearchSourceRefRow,
} from './search-repository.types.js';

export type {
  SearchCountRow,
  SearchResultPage,
  SearchResultRow,
  SearchSourceRefRow,
  VisibleFileContextRow,
};

/** Основной бюджет одного SQL-запроса в `SearchRepository.search()` (мс). */
const SEARCH_STATEMENT_TIMEOUT_MS = 3_000;
/** Ограниченный бюджет запасного подстрокового поиска внутри одной беседы (мс, #1964). */
const CONVERSATION_SUBSTRING_TIMEOUT_MS = 1_500;
/** Порог FTS-совпадений, выше которого `fts_leg` ограничивает кандидатов до `LIMIT 3000` перед `ts_rank_cd` (#1695). */
const FTS_CANDIDATE_CAP = 3_000;

/**
 * Единственная точка доступа модуля search к `search_documents`/`search_queries`
 * (patterns.md, repository pattern). Чужие таблицы не читаются: источники
 * приходят провайдерами портов (ADR-0012), имена — портами модулей.
 *
 * Тяжёлый запрос ограничен: `statement_timeout=3s` и порог триграмм
 * ставятся SET LOCAL в транзакции (глобальный SET на pooled-соединении
 * изменил бы поведение подсказки контрагентов #460). Таймаут — явный
 * `SEARCH_TIMEOUT` (504), а не пустая выдача.
 */
@Injectable()
export class SearchRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(SearchRepository.name);
  }

  /** Есть ли в проекции хоть одна строка: отличает «ничего не найдено» от
   *  «индекс ещё не наполнен» (`hint='index_empty'`, #952 Р15). */
  async hasDocuments(): Promise<boolean> {
    const row = await this.prisma.searchDocument.findFirst({ select: { sourceId: true } });
    return row !== null;
  }

  /** Есть ли в запросе значимые слова (`numnode`): учитывает стоп-префиксы длиной ≥ 3
   *  (например, «раз» → «разработка») и составные префиксы с `@`/точкой (`a@in`, #1801, #1964). */
  async hasSearchTerms(q: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT numnode(${buildTsqExpr(q)})::int AS n
    `);
    return (rows[0]?.n ?? 0) > 0;
  }

  /**
   * Есть ли в запросе хотя бы одно НЕ-стоп-словное (точное) слово или составной литерал (`a@in`, `a.puz`).
   * Используется, чтобы отличать «так»/«раз» (одиночные стоп-слова) от значимых подстрок вроде «etrov»:
   * для стоп-слов запрещён подстроковый fallback и при 0 результатах выдаётся `hint: 'stopwords'` (#1964).
   */
  async hasExactSearchTerms(q: string): Promise<boolean> {
    if (buildPrefixTsQueryParts(q)?.literals) return true;
    const rows = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT numnode(${buildExactTsqExpr(q)})::int AS n
    `);
    return (rows[0]?.n ?? 0) > 0;
  }

  /** Счётчики + страница в одной транзакции с локальными настройками. */
  async search(params: SearchSqlParams): Promise<SearchResultPage> {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(
            `SET LOCAL statement_timeout = '${SEARCH_STATEMENT_TIMEOUT_MS}ms'`,
          );
          await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = 0.55`);
          await tx.$executeRawUnsafe(`SET LOCAL random_page_cost = 1.1`);

          const scopedAttachmentFileIds = await resolveScopedAttachmentFileIds(tx, params);
          const scopedParams: SearchSqlParams =
            scopedAttachmentFileIds !== undefined ? { ...params, scopedAttachmentFileIds } : params;

          // Фаза 1 — без триграмм; пороги считаются строго по выбранным `params.types` (#1264).
          let counts = await tx.$queryRaw<SearchCountRow[]>(buildCountsSql(scopedParams, false));
          const selectedSet = new Set(params.types);
          const selectedCounts = counts.filter((row) => selectedSet.has(row.source_type));
          const ftsMatches = selectedCounts.reduce((sum, row) => sum + row.fts_cnt, 0);
          const attFtsMatches = selectedCounts.reduce(
            (sum, row) => sum + (row.att_fts_cnt ?? 0),
            0,
          );

          const queryWordCount = params.q.trim().split(/\s+/u).filter(Boolean).length;
          const attachmentTrgmHits = await runAttachmentTrgmFallback(tx, {
            params,
            scopedParams,
            scopedAttachmentFileIds,
            ftsMatches,
            attFtsMatches,
            queryWordCount,
            primaryTimeoutMs: SEARCH_STATEMENT_TIMEOUT_MS,
            logger: this.logger,
          });

          const includeTitleTrigram = ftsMatches < 5 && queryWordCount <= 4;
          const effectiveParams: SearchSqlParams = {
            ...scopedParams,
            ...(attachmentTrgmHits.length > 0 ? { attachmentTrgmHits } : {}),
            ...(!includeTitleTrigram ? { disableTitleTrigram: true } : {}),
            ...(ftsMatches > FTS_CANDIDATE_CAP ? { capFtsCandidates: true } : {}),
          };

          if (includeTitleTrigram || attachmentTrgmHits.length > 0) {
            counts = await tx.$queryRaw<SearchCountRow[]>(
              buildCountsSql(effectiveParams, includeTitleTrigram),
            );
          }
          const rows = await tx.$queryRaw<SearchResultRow[]>(buildPageSql(effectiveParams));
          if (attachmentTrgmHits.length > 0) {
            const snippetByKey = new Map(
              attachmentTrgmHits.map((hit) => [`${hit.sourceType}:${hit.sourceId}`, hit.snippet]),
            );
            for (const row of rows) {
              if (row.body_headline.trim() !== '') continue;
              const fallbackSnippet = snippetByKey.get(`${row.source_type}:${row.source_id}`);
              if (fallbackSnippet) {
                row.body_headline = fallbackSnippet;
                row.body_hit = true;
              }
            }
          }
          return { rows, counts };
        },
        // До 4 последовательных SQL-запросов по `statement_timeout = 3000ms` — таймаут транзакции выше дефолта 5 с (P2028, #1269).
        { timeout: 12_500 },
      );
    } catch (error) {
      if (isStatementTimeout(error)) {
        throw new DomainException(ErrorCode.SEARCH_TIMEOUT, 'Search timed out');
      }
      throw error;
    }
  }

  /**
   * Запасной подстроковый поиск внутри одной беседы (`conversationId`, #1964),
   * запускается только когда основной FTS вернул `0` совпадений для значимого запроса
   * (например, середина email/логина `etrov` в `i.petrov@example.com` или кусок шифра).
   */
  async searchConversationSubstring(params: SearchSqlParams): Promise<SearchResultPage> {
    if (!params.conversationId) return { rows: [], counts: [] };
    const tokens = extractConversationSubstringTokens(params.q);
    if (!tokens) return { rows: [], counts: [] };
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(
            `SET LOCAL statement_timeout = '${CONVERSATION_SUBSTRING_TIMEOUT_MS}ms'`,
          );
          const counts = await tx.$queryRaw<SearchCountRow[]>(
            buildConversationSubstringCountSql(params, tokens),
          );
          if (counts.length === 0) return { rows: [], counts: [] };
          const rows = await tx.$queryRaw<SearchResultRow[]>(
            buildConversationSubstringPageSql(params, tokens),
          );
          return { rows, counts };
        },
        { timeout: 4_500 },
      );
    } catch (error) {
      if (isStatementTimeout(error)) {
        throw new DomainException(ErrorCode.SEARCH_TIMEOUT, 'Search timed out');
      }
      throw error;
    }
  }

  /** Номера задач/писем для подписей сообщений (своя проекция). */
  async sourceRefs(type: 'task' | 'letter', ids: readonly string[]): Promise<SearchSourceRefRow[]> {
    if (ids.length === 0) return [];
    return this.prisma.$queryRaw<SearchSourceRefRow[]>(Prisma.sql`
      SELECT source_type, source_id, payload
      FROM search_documents
      WHERE source_type = ${type} AND source_id = ANY(${[...new Set(ids)]}::uuid[])
    `);
  }

  /**
   * Батчево выбирает по одному лучшему ВИДИМОМУ пользователю родительскому документу
   * (`letter > task > kb_page > message`) для каждого файла выдачи (#1833).
   */
  async findVisibleFileContexts(
    fileIds: readonly string[],
    parentVisibility: Prisma.Sql,
    opts?: {
      enabledTypes?: readonly SearchSourceType[];
      projectId?: string;
      excludeConfidential?: boolean;
      secretProjectIds?: readonly string[];
    },
  ): Promise<VisibleFileContextRow[]> {
    const unique = [...new Set(fileIds)];
    const allowedParentTypes = filterFileParentTypes(opts?.enabledTypes);
    if (unique.length === 0 || allowedParentTypes.length === 0) return [];
    return this.prisma.$queryRaw<VisibleFileContextRow[]>(
      buildVisibleFileContextsSql(unique, parentVisibility, allowedParentTypes, opts),
    );
  }

  /**
   * Векторная HNSW-нога гибридного поиска `mode=semantic` (#1252, ADR-0052):
   * запускает в транзакции `set_config` (`statement_timeout = 4000ms`, `hnsw.iterative_scan = relaxed_order`,
   * `hnsw.ef_search = 100`) и возвращает до `docLimit` уникальных документов с их лучшим чанком.
   */
  async findVectorCandidates(
    params: SearchSqlParams,
    opts: { queryVector: readonly number[]; embeddingModel: string; docLimit: number },
  ): Promise<VectorCandidateChunk[]> {
    const vectorLiteral = toPgVectorLiteral(opts.queryVector);
    const rows = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw(Prisma.sql`
          SELECT
            set_config('statement_timeout', '4000ms', true),
            set_config('hnsw.iterative_scan', 'relaxed_order', true),
            set_config('hnsw.ef_search', ${String(DEFAULT_HNSW_EF_SEARCH)}, true),
            set_config('hnsw.max_scan_tuples', ${String(DEFAULT_HNSW_MAX_SCAN_TUPLES)}, true)
        `);
        return tx.$queryRaw<VectorCandidateRawRow[]>(
          buildVectorCandidatesSql(params, {
            vectorLiteral,
            embeddingModel: opts.embeddingModel,
            docLimit: opts.docLimit,
          }),
        );
      },
      // Таймаут транзакции выше `statement_timeout = 4000ms`, исключая обрыв Prisma P2028 на 5 с (#1269).
      { timeout: 6_500 },
    );
    return mapVectorCandidateRows(rows);
  }

  /** Догружает строки `search_documents` по ключам векторных кандидатов с `baseFilter`, `confidential = false` и локальным `statement_timeout`. */
  async findSemanticDocsByKeys(
    params: SearchSqlParams,
    keys: readonly SearchDocKey[],
  ): Promise<SemanticDocRawRow[]> {
    if (keys.length === 0) return [];
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT set_config('statement_timeout', '3000ms', true)`);
      return tx.$queryRaw<SemanticDocRawRow[]>(buildSemanticDocsByKeysSql(params, keys));
    });
  }

  /**
   * Возвращает свежие подсказки (≤ 4 на каждый доступный тип сущности) для поповера `++`/`@@`
   * и окна «Ссылка» при пустом/коротком запросе (#1395).
   */
  async findMentionSuggestions(opts: {
    visibility: Prisma.Sql;
    enabledTypes: readonly EntityMentionKind[];
    projectId: string | null;
    onlyProject?: boolean;
  }): Promise<SearchResultRow[]> {
    if (opts.enabledTypes.length === 0) return [];
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT set_config('statement_timeout', '3000ms', true)`);
      return tx.$queryRaw<SearchResultRow[]>(buildMentionSuggestionsSql(opts));
    });
  }
}
