import type { PinoLogger } from 'nestjs-pino';
import type { SearchSourceType } from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import {
  attachmentTrgmCandidatesSql,
  hasLongWordForAttachmentTrgm,
  mapAttachmentTrgmRows,
  MAX_SCOPED_ATTACHMENT_FILES,
  scopedAttachmentFileIdsSql,
  type AttachmentTrgmCandidate,
  type AttachmentTrgmRawRow,
} from './search-query-attachments.sql.js';
import { baseFilter, type SearchSqlParams } from './search-query.sql.js';
import { isPgStatementTimeout } from './search-repository.types.js';

/** Источники проекции, поддерживающие постраничный индекс вложений (`file_text_pages`). */
export const ATTACHMENT_SEARCH_SOURCES: ReadonlySet<SearchSourceType> = new Set([
  'letter',
  'message',
  'kb_page',
  'file',
]);

/** Короткий изолированный бюджет (SAVEPOINT) для мягкого OCR-триграммного fallback (#1774). */
const ATTACHMENT_TRGM_TIMEOUT_MS = 700;
/** Максимум слов запроса для глобального `pg_trgm` fallback по `file_text_pages` (1–2 слова — опечатки терминов/фамилий, #1774). */
const ATTACHMENT_TRGM_MAX_WORDS_GLOBAL = 2;
/** Максимум слов запроса для `pg_trgm` fallback внутри узкого скоупа (`conversationId`/`projectId`, #1774). */
const ATTACHMENT_TRGM_MAX_WORDS_SCOPED = 4;

/**
 * Собирает `file_id` вложений для узкого скоупа (`conversationId`/`projectId`, #1774),
 * чтобы `file_text_pages` работал по `BitmapAnd` (`file_id = ANY($arr)`) либо пропускался за 0 мс.
 */
export async function resolveScopedAttachmentFileIds(
  tx: Prisma.TransactionClient,
  params: SearchSqlParams,
): Promise<readonly string[] | undefined> {
  const hasScopedFilter = Boolean(params.conversationId || params.projectId);
  const hasAnyAttachmentEnabled = params.enabledTypes.some((t) => ATTACHMENT_SEARCH_SOURCES.has(t));
  if (!hasScopedFilter || !hasAnyAttachmentEnabled) return undefined;
  const scopedRows = await tx.$queryRaw<{ file_id: string }[]>(
    scopedAttachmentFileIdsSql(baseFilter(params)),
  );
  if (scopedRows.length > MAX_SCOPED_ATTACHMENT_FILES) return undefined;
  return scopedRows.map((row) => row.file_id);
}

/**
 * Мягкий `pg_trgm` fallback по `file_text_pages` при опечатках OCR (#1250, #1264, #1269, #1774):
 * изолирован в SAVEPOINT с коротким таймаутом `700 мс`, чтобы перегруз fallback не ронял поиск в 504.
 */
export async function runAttachmentTrgmFallback(
  tx: Prisma.TransactionClient,
  opts: {
    params: SearchSqlParams;
    scopedParams: SearchSqlParams;
    scopedAttachmentFileIds: readonly string[] | undefined;
    ftsMatches: number;
    attFtsMatches: number;
    queryWordCount: number;
    primaryTimeoutMs: number;
    logger?: PinoLogger;
  },
): Promise<AttachmentTrgmCandidate[]> {
  const { params, scopedParams, scopedAttachmentFileIds, ftsMatches, attFtsMatches } = opts;
  const hasAttachmentSources = params.types.some((t) => ATTACHMENT_SEARCH_SOURCES.has(t));
  const hasScopedAttachments =
    scopedAttachmentFileIds === undefined || scopedAttachmentFileIds.length > 0;
  const maxAttTrgmWords =
    scopedAttachmentFileIds !== undefined
      ? ATTACHMENT_TRGM_MAX_WORDS_SCOPED
      : ATTACHMENT_TRGM_MAX_WORDS_GLOBAL;

  if (
    !hasAttachmentSources ||
    !hasScopedAttachments ||
    ftsMatches >= 5 ||
    attFtsMatches !== 0 ||
    opts.queryWordCount > maxAttTrgmWords ||
    !hasLongWordForAttachmentTrgm(params.q)
  ) {
    return [];
  }

  await tx.$executeRawUnsafe(`SAVEPOINT att_trgm_sp`);
  try {
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${ATTACHMENT_TRGM_TIMEOUT_MS}ms'`);
    const rawAttTrgm = await tx.$queryRaw<AttachmentTrgmRawRow[]>(
      attachmentTrgmCandidatesSql(
        params.q,
        baseFilter(scopedParams, params.types),
        scopedAttachmentFileIds,
      ),
    );
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${opts.primaryTimeoutMs}ms'`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT att_trgm_sp`);
    return mapAttachmentTrgmRows(rawAttTrgm, params.q);
  } catch (trgmError) {
    if (!isPgStatementTimeout(trgmError)) throw trgmError;
    await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT att_trgm_sp`);
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT att_trgm_sp`);
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${opts.primaryTimeoutMs}ms'`);
    opts.logger?.warn(
      {
        actorId: params.actorId,
        scoped: Boolean(params.conversationId || params.projectId),
        wordCount: opts.queryWordCount,
      },
      'Attachment trigram fallback timed out; continuing with primary search results',
    );
    return [];
  }
}
