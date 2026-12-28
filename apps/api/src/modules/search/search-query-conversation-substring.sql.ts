import { SEARCH_LIMITS } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../../core/database/like-pattern.js';
import { baseFilter, type SearchSqlParams } from './search-query-filters.sql.js';
import { cursorPredicateSql } from './search-query-tsq.sql.js';

/** Максимум слов запроса для подстрокового fallback внутри одной беседы (#1964). */
const MAX_SUBSTRING_TOKENS = 4;
/** Минимальная длина токена для подстрокового fallback внутри одной беседы (#1964). */
const MIN_SUBSTRING_TOKEN_LEN = 2;

/**
 * Разбирает запрос в нормализованные подстроки (`ё → е`, нижний регистр) для запасного
 * поиска внутри одной беседы (`conversationId`), когда FTS по целым словам/началам слов
 * не нашёл совпадений (например, часть почты/логина `etrov` в `i.petrov@example.com` или кусок шифра, #1964).
 * Возвращает `null`, если запрос содержит операторы websearch (`"`, `OR`, ведущий `-`)
 * или не содержит осмысленных токенов длиной ≥ 2.
 */
export function extractConversationSubstringTokens(query: string): string[] | null {
  const trimmed = query.trim();
  if (trimmed.length < MIN_SUBSTRING_TOKEN_LEN) return null;
  if (trimmed.includes('"') || /\bOR\b/u.test(trimmed) || /(?:^|\s)-/u.test(trimmed)) {
    return null;
  }
  const rawTokens = trimmed
    .toLowerCase()
    .replaceAll('ё', 'е')
    .split(/\s+/u)
    .filter((token) => token.length >= MIN_SUBSTRING_TOKEN_LEN && /[\p{L}\p{N}]/u.test(token));
  if (rawTokens.length === 0 || rawTokens.length > MAX_SUBSTRING_TOKENS) return null;
  return [...new Set(rawTokens)];
}

/** Предикат точного подстрокового вхождения каждого токена в `body` или `keywords` (без учёта регистра и `ё/е`). */
function substringTokensPredicateSql(tokens: readonly string[]): Prisma.Sql {
  const clauses = tokens.map((token) => {
    const pattern = `%${escapeLikePattern(token)}%`;
    return Prisma.sql`(
      replace(lower(doc.body), 'ё', 'е') LIKE ${pattern} ESCAPE '\\'
      OR replace(lower(doc.keywords), 'ё', 'е') LIKE ${pattern} ESCAPE '\\'
    )`;
  });
  return Prisma.join(clauses, ' AND ');
}

/**
 * Счётчик подстроковых совпадений внутри одной беседы (`conversationId`, ограничен капом `totalCap + 1`).
 * Работает поверх индекса `search_documents_conversation_id_idx` и строго соблюдает `baseFilter` (ACL/даты/конфиденциальность).
 */
export function buildConversationSubstringCountSql(
  p: SearchSqlParams,
  tokens: readonly string[],
): Prisma.Sql {
  const base = baseFilter(p, ['message']);
  return Prisma.sql`
    SELECT 'message'::text AS source_type,
           count(*)::int AS cnt,
           0::int AS fts_cnt,
           0::int AS att_fts_cnt
    FROM (
      SELECT 1
      FROM search_documents doc
      WHERE ${base}
        AND ${substringTokensPredicateSql(tokens)}
      LIMIT ${SEARCH_LIMITS.totalCap + 1}
    ) capped
    HAVING count(*) > 0
  `;
}

/**
 * Страница подстрокового fallback внутри одной беседы (`conversationId`, #1964):
 * возвращает ту же структуру `SearchResultRow`, что и `buildPageSql`, поддерживая
 * сортировку `newest`/`relevance` и курсорную пагинацию с микросекундами.
 */
export function buildConversationSubstringPageSql(
  p: SearchSqlParams,
  tokens: readonly string[],
): Prisma.Sql {
  const base = baseFilter(p, ['message']);
  const cursor = cursorPredicateSql(p.cursor);
  const order =
    p.sort === 'relevance'
      ? Prisma.sql`ORDER BY s.score_int DESC, s.source_type ASC, s.source_id ASC`
      : Prisma.sql`ORDER BY s.source_created_at DESC, s.source_type ASC, s.source_id ASC`;
  return Prisma.sql`
    WITH scored AS (
      SELECT doc.source_type,
             doc.source_id,
             doc.title,
             doc.body,
             doc.payload,
             doc.source_created_at,
             doc.author_id,
             doc.participant_ids,
             24000::int AS score_int,
             false AS exact_leg,
             false AS fts_leg,
             true AS trgm_leg,
             false AS cp_leg,
             false AS title_hit,
             true AS body_hit
      FROM search_documents doc
      WHERE ${base}
        AND ${substringTokensPredicateSql(tokens)}
    )
    SELECT s.source_type,
           s.source_id,
           s.title,
           s.body,
           s.payload,
           s.source_created_at,
           to_char(s.source_created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_created_at_iso,
           s.author_id,
           s.participant_ids,
           s.score_int,
           s.exact_leg,
           s.fts_leg,
           s.trgm_leg,
           s.cp_leg,
           s.title_hit,
           s.body_hit,
           false AS number_hit,
           (EXTRACT(EPOCH FROM (now() - s.source_created_at)) < 302400) AS recent_hit,
           ''::text AS body_headline
    FROM scored s
    ${cursor}
    ${order}
    LIMIT ${p.limit + 1}
  `;
}
