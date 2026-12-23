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
import {
  attachmentTrgmCandidatesSql,
  hasLongWordForAttachmentTrgm,
  mapAttachmentTrgmRows,
  MAX_SCOPED_ATTACHMENT_FILES,
  scopedAttachmentFileIdsSql,
  type AttachmentTrgmCandidate,
  type AttachmentTrgmRawRow,
} from './search-query-attachments.sql.js';
import {
  baseFilter,
  buildCountsSql,
  buildPageSql,
  type SearchSqlParams,
} from './search-query.sql.js';
import { buildTsqExpr } from './search-query-tsq.sql.js';
import type { SearchDocKey, VectorCandidateChunk } from './search-rrf.js';
import {
  buildSemanticDocsByKeysSql,
  buildVectorCandidatesSql,
  mapVectorCandidateRows,
  type SemanticDocRawRow,
  type VectorCandidateRawRow,
} from './search-semantic.sql.js';

import {
  isPgStatementTimeout,
  isStatementTimeout,
  type SearchCountRow,
  type SearchResultPage,
  type SearchResultRow,
  type SearchSourceRefRow,
} from './search-repository.types.js';

export type { SearchCountRow, SearchResultPage, SearchResultRow, SearchSourceRefRow };

/** Источники проекции, поддерживающие постраничный индекс вложений (`file_text_pages`). */
const ATTACHMENT_SEARCH_SOURCES: ReadonlySet<SearchSourceType> = new Set([
  'letter',
  'message',
  'kb_page',
]);

/** Основной бюджет одного SQL-запроса в `SearchRepository.search()` (мс). */
const SEARCH_STATEMENT_TIMEOUT_MS = 3_000;
/** Короткий изолированный бюджет (SAVEPOINT) для мягкого OCR-триграммного fallback (#1774). */
const ATTACHMENT_TRGM_TIMEOUT_MS = 700;
/** Максимум слов запроса для глобального `pg_trgm` fallback по `file_text_pages` (1–2 слова — опечатки терминов/фамилий, #1774). */
const ATTACHMENT_TRGM_MAX_WORDS_GLOBAL = 2;
/** Максимум слов запроса для `pg_trgm` fallback внутри узкого скоупа (`conversationId`/`projectId`, #1774). */
const ATTACHMENT_TRGM_MAX_WORDS_SCOPED = 4;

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

  /** Есть ли в запросе значимые слова (`numnode`): стоп-словный запрос даёт
   *  подсказку «уточните запрос», а не пустоту без объяснения; учитывает и
   *  составные префиксы с `@`/точкой (например `a@in`, #1801). */
  async hasSearchTerms(q: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT numnode(${buildTsqExpr(q)})::int AS n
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
          // Единый порог `0.55` для `q <% doc.title` и `q <% ftp.text` (#1250, #1269): ловит реальные
          // опечатки в словах (0.58–0.80), не пропуская случайный шум на общих суффиксах/годах (~0.45).
          await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = 0.55`);
          // NVMe/SSD-стоимость случайного чтения (#1281): предотвращает ложный `Seq Scan` с
          // дорогим `word_similarity` по всем страницам `file_text_pages` вместо GIN-триграмм.
          await tx.$executeRawUnsafe(`SET LOCAL random_page_cost = 1.1`);

          // Быстрый путь для узкого скоупа (`conversationId`/`projectId`, #1774): собираем `file_id`
          // вложений из `search_documents` один раз, чтобы `file_text_pages` работал по `BitmapAnd`
          // (`file_id = ANY($arr)`) либо пропускался за 0 мс при отсутствии вложений.
          const hasScopedFilter = Boolean(params.conversationId || params.projectId);
          const hasAnyAttachmentEnabled = params.enabledTypes.some((t) =>
            ATTACHMENT_SEARCH_SOURCES.has(t),
          );
          let scopedAttachmentFileIds: readonly string[] | undefined;
          if (hasScopedFilter && hasAnyAttachmentEnabled) {
            const scopedRows = await tx.$queryRaw<{ file_id: string }[]>(
              scopedAttachmentFileIdsSql(baseFilter(params)),
            );
            if (scopedRows.length <= MAX_SCOPED_ATTACHMENT_FILES) {
              scopedAttachmentFileIds = scopedRows.map((row) => row.file_id);
            }
          }
          const scopedParams: SearchSqlParams =
            scopedAttachmentFileIds !== undefined ? { ...params, scopedAttachmentFileIds } : params;

          // Фаза 1 — без триграмм; порог `< 5` и запуск OCR-триграмм считаются строго по
          // выбранным `params.types` (как и `trgm_leg` в `buildPageSql`), исключая рассинхрон
          // `total: 0` при непустых `items` (#1264).
          let counts = await tx.$queryRaw<SearchCountRow[]>(buildCountsSql(scopedParams, false));
          const selectedSet = new Set(params.types);
          const selectedCounts = counts.filter((row) => selectedSet.has(row.source_type));
          const ftsMatches = selectedCounts.reduce((sum, row) => sum + row.fts_cnt, 0);
          const attFtsMatches = selectedCounts.reduce(
            (sum, row) => sum + (row.att_fts_cnt ?? 0),
            0,
          );

          // Мягкий `pg_trgm` fallback по `file_text_pages` при опечатках OCR (#1250, #1264, #1269, #1774):
          // в глобальном поиске ограничен 1–2 словами (длинные фразы не греют GIN-триграммы на 387K+ страниц),
          // в узком скоупе (`conversationId`/`projectId`) — до 4 слов; всегда изолирован SAVEPOINT
          // с коротким таймаутом 700 мс, чтобы перегруз fallback не ронял основной поиск в 504.
          const hasAttachmentSources = params.types.some((t) => ATTACHMENT_SEARCH_SOURCES.has(t));
          const hasScopedAttachments =
            scopedAttachmentFileIds === undefined || scopedAttachmentFileIds.length > 0;
          const queryWordCount = params.q.trim().split(/\s+/u).filter(Boolean).length;
          const maxAttTrgmWords =
            scopedAttachmentFileIds !== undefined
              ? ATTACHMENT_TRGM_MAX_WORDS_SCOPED
              : ATTACHMENT_TRGM_MAX_WORDS_GLOBAL;
          let attachmentTrgmHits: AttachmentTrgmCandidate[] = [];
          if (
            hasAttachmentSources &&
            hasScopedAttachments &&
            ftsMatches < 5 &&
            attFtsMatches === 0 &&
            queryWordCount <= maxAttTrgmWords &&
            hasLongWordForAttachmentTrgm(params.q)
          ) {
            await tx.$executeRawUnsafe(`SAVEPOINT att_trgm_sp`);
            try {
              await tx.$executeRawUnsafe(
                `SET LOCAL statement_timeout = '${ATTACHMENT_TRGM_TIMEOUT_MS}ms'`,
              );
              const rawAttTrgm = await tx.$queryRaw<AttachmentTrgmRawRow[]>(
                attachmentTrgmCandidatesSql(
                  params.q,
                  baseFilter(scopedParams, params.types),
                  scopedAttachmentFileIds,
                ),
              );
              await tx.$executeRawUnsafe(
                `SET LOCAL statement_timeout = '${SEARCH_STATEMENT_TIMEOUT_MS}ms'`,
              );
              await tx.$executeRawUnsafe(`RELEASE SAVEPOINT att_trgm_sp`);
              attachmentTrgmHits = mapAttachmentTrgmRows(rawAttTrgm, params.q);
            } catch (trgmError) {
              if (!isPgStatementTimeout(trgmError)) throw trgmError;
              await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT att_trgm_sp`);
              await tx.$executeRawUnsafe(`RELEASE SAVEPOINT att_trgm_sp`);
              await tx.$executeRawUnsafe(
                `SET LOCAL statement_timeout = '${SEARCH_STATEMENT_TIMEOUT_MS}ms'`,
              );
              this.logger?.warn(
                { actorId: params.actorId, scoped: hasScopedFilter, wordCount: queryWordCount },
                'Attachment trigram fallback timed out; continuing with primary search results',
              );
            }
          }

          const includeTitleTrigram = ftsMatches < 5 && queryWordCount <= 4;
          const effectiveParams: SearchSqlParams = {
            ...scopedParams,
            ...(attachmentTrgmHits.length > 0 ? { attachmentTrgmHits } : {}),
            // Синхронизируем включение `trgm_leg` с `buildCountsSql`, исключая рассинхрон `total` vs `items` (#1269).
            ...(!includeTitleTrigram ? { disableTitleTrigram: true } : {}),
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
   * Если передан проверенный на видимость `projectId`, сущности этого проекта сортируются выше.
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
      return tx.$queryRaw<SearchResultRow[]>(Prisma.sql`
        WITH ranked AS (
          SELECT
            doc.source_type,
            doc.source_id,
            doc.title,
            doc.body,
            doc.payload,
            doc.source_created_at,
            doc.author_id,
            doc.participant_ids,
            ROW_NUMBER() OVER (
              PARTITION BY doc.source_type
              ORDER BY
                ${
                  opts.projectId
                    ? Prisma.sql`(doc.project_id = ${opts.projectId}::uuid) DESC NULLS LAST,`
                    : Prisma.empty
                }
                doc.source_updated_at DESC,
                doc.source_id ASC
            ) AS rn
          FROM search_documents doc
          WHERE doc.source_type = ANY(${[...opts.enabledTypes]}::text[])
            ${
              opts.onlyProject && opts.projectId
                ? Prisma.sql`AND doc.project_id = ${opts.projectId}::uuid`
                : Prisma.empty
            }
            AND ${opts.visibility}
        )
        SELECT
          source_type,
          source_id,
          title,
          body,
          payload,
          source_created_at,
          author_id,
          participant_ids,
          100000::int AS score_int,
          true AS exact_leg,
          false AS fts_leg,
          false AS trgm_leg,
          false AS cp_leg,
          false AS title_hit,
          false AS body_hit,
          false AS number_hit,
          false AS recent_hit,
          ''::text AS body_headline
        FROM ranked
        WHERE rn <= 4
        ORDER BY source_type ASC, rn ASC
      `);
    });
  }
}
