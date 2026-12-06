import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type SearchMatchMeta,
  type SearchMatchSource,
  type SearchSourceType,
} from '@nodus/contracts';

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
  type AttachmentTrgmCandidate,
  type AttachmentTrgmRawRow,
} from './search-query-attachments.sql.js';
import {
  baseFilter,
  buildCountsSql,
  buildPageSql,
  type SearchSqlParams,
} from './search-query.sql.js';
import type { SearchDocKey, VectorCandidateChunk } from './search-rrf.js';
import {
  buildSemanticDocsByKeysSql,
  buildVectorCandidatesSql,
  mapVectorCandidateRows,
  type SemanticDocRawRow,
  type VectorCandidateRawRow,
} from './search-semantic.sql.js';

/** Строка выдачи из SQL (до сборки DTO: имена резолвит сервис портами). */
export interface SearchResultRow {
  source_type: SearchSourceType;
  source_id: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  source_created_at: Date;
  author_id: string | null;
  participant_ids: string[];
  score_int: number;
  exact_leg: boolean;
  fts_leg: boolean;
  trgm_leg: boolean;
  cp_leg: boolean;
  title_hit: boolean;
  body_hit: boolean;
  number_hit: boolean;
  recent_hit: boolean;
  body_headline: string;
  /** Откалиброванная оценка кросс-энкодера (`0.00–0.99`), присутствует только в `mode=semantic` (#1252). */
  relevance_score?: number;
  /** Тип совпадения для UI-меток (`title`, `body`, `attachment_pdf`, `kb_section` и др., #1252). */
  match_source?: SearchMatchSource;
  /** Метаданные точки совпадения (`page`, `fileName`, `headingSlug`, `headingTitle`, #1252). */
  match_meta?: SearchMatchMeta;
}

export interface SearchCountRow {
  source_type: SearchSourceType;
  cnt: number;
  fts_cnt: number;
  att_fts_cnt?: number;
}

export interface SearchResultPage {
  rows: SearchResultRow[];
  counts: SearchCountRow[];
}

/** Поля номеров для подписи сообщений — из СВОЕЙ проекции (#952 Р9): чужие
 *  таблицы задач/писем отсюда не читаются. */
export interface SearchSourceRefRow {
  source_type: SearchSourceType;
  source_id: string;
  payload: Record<string, unknown>;
}

/** Источники проекции, поддерживающие постраничный индекс вложений (`file_text_pages`). */
const ATTACHMENT_SEARCH_SOURCES: ReadonlySet<SearchSourceType> = new Set([
  'letter',
  'message',
  'kb_page',
]);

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
  constructor(private readonly prisma: PrismaService) {}

  /** Есть ли в проекции хоть одна строка: отличает «ничего не найдено» от
   *  «индекс ещё не наполнен» (`hint='index_empty'`, #952 Р15). */
  async hasDocuments(): Promise<boolean> {
    const row = await this.prisma.searchDocument.findFirst({ select: { sourceId: true } });
    return row !== null;
  }

  /** Есть ли в запросе значимые слова (`numnode`): стоп-словный запрос даёт
   *  подсказку «уточните запрос», а не пустоту без объяснения. */
  async hasSearchTerms(q: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT numnode(websearch_to_tsquery('russian', ${q}))::int AS n
    `);
    return (rows[0]?.n ?? 0) > 0;
  }

  /** Счётчики + страница в одной транзакции с локальными настройками. */
  async search(params: SearchSqlParams): Promise<SearchResultPage> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '3000ms'`);
        await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = 0.4`);
        // Фаза 1 — без триграмм; порог `< 5` и запуск OCR-триграмм считаются строго по
        // выбранным `params.types` (как и `trgm_leg` в `buildPageSql`), исключая рассинхрон
        // `total: 0` при непустых `items` (#1264).
        let counts = await tx.$queryRaw<SearchCountRow[]>(buildCountsSql(params, false));
        const selectedSet = new Set(params.types);
        const selectedCounts = counts.filter((row) => selectedSet.has(row.source_type));
        const ftsMatches = selectedCounts.reduce((sum, row) => sum + row.fts_cnt, 0);
        const attFtsMatches = selectedCounts.reduce((sum, row) => sum + (row.att_fts_cnt ?? 0), 0);

        // Мягкий `pg_trgm` fallback по `file_text_pages` при опечатках OCR (#1250, #1264):
        // запускается только когда среди выбранных типов есть носители вложений,
        // FTS дал < 5 совпадений (и по вложениям 0) и в запросе есть длинное слово (≥ 5 букв).
        const hasAttachmentSources = params.types.some((t) => ATTACHMENT_SEARCH_SOURCES.has(t));
        let attachmentTrgmHits: AttachmentTrgmCandidate[] = [];
        if (
          hasAttachmentSources &&
          ftsMatches < 5 &&
          attFtsMatches === 0 &&
          hasLongWordForAttachmentTrgm(params.q)
        ) {
          await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = 0.55`);
          const rawAttTrgm = await tx.$queryRaw<AttachmentTrgmRawRow[]>(
            attachmentTrgmCandidatesSql(params.q, baseFilter(params, params.types)),
          );
          await tx.$executeRawUnsafe(`SET LOCAL pg_trgm.word_similarity_threshold = 0.4`);
          attachmentTrgmHits = mapAttachmentTrgmRows(rawAttTrgm, params.q);
        }

        const effectiveParams: SearchSqlParams =
          attachmentTrgmHits.length > 0 ? { ...params, attachmentTrgmHits } : params;

        if (ftsMatches < 5 || attachmentTrgmHits.length > 0) {
          counts = await tx.$queryRaw<SearchCountRow[]>(
            buildCountsSql(effectiveParams, ftsMatches < 5),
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
      });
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
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT set_config('statement_timeout', '4000ms', true)`);
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true)`,
      );
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('hnsw.ef_search', ${String(DEFAULT_HNSW_EF_SEARCH)}, true)`,
      );
      await tx.$executeRaw(
        Prisma.sql`SELECT set_config('hnsw.max_scan_tuples', ${String(DEFAULT_HNSW_MAX_SCAN_TUPLES)}, true)`,
      );
      return tx.$queryRaw<VectorCandidateRawRow[]>(
        buildVectorCandidatesSql(params, {
          vectorLiteral,
          embeddingModel: opts.embeddingModel,
          docLimit: opts.docLimit,
        }),
      );
    });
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
}

/** Postgres 57014 / Prisma P2028 (закрытая по таймауту транзакция). */
function isStatementTimeout(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  const message = error instanceof Error ? error.message : '';
  return (
    code === 'P2028' ||
    code === '57014' ||
    message.includes('57014') ||
    /statement timeout/iu.test(message)
  );
}
