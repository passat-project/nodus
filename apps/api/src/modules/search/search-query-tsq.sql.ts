import { Prisma } from '../../generated/prisma/client.js';
import { buildPrefixTsQuery } from './search-text.js';

/** Курсор пагинации выдачи единого поиска (relevance или newest). */
export type SearchCursor =
  | { kind: 'relevance'; scoreInt: number; type: string; id: string }
  | { kind: 'newest'; createdAtIso: string; type: string; id: string };

/** Минимальная длина токена для префиксного `:*` в постраничном индексе вложений `file_text_pages` (#1774). */
const ATTACHMENT_PREFIX_MIN_TOKEN_LEN = 3;

/**
 * Формирует SQL-выражение `tsquery` с поддержкой префиксного поиска по шифрам,
 * кодам и кастомным атрибутам (`205` → `205:*` поверх существующего GIN-индекса, #1395).
 */
export function buildTsqExpr(query: string): Prisma.Sql {
  const prefixTs = buildPrefixTsQuery(query);
  return prefixTs
    ? Prisma.sql`(websearch_to_tsquery('russian', ${query}) || to_tsquery('russian', ${prefixTs}))`
    : Prisma.sql`websearch_to_tsquery('russian', ${query})`;
}

/**
 * Формирует `tsquery` для постраничного текста вложений `file_text_pages` (#1774):
 * префиксное расширение `:*` включается только для токенов длиной ≥ 3 символов,
 * чтобы короткие 2-буквенные запросы («Ша») не матчили десятки тысяч страниц PDF,
 * при этом точные короткие аббревиатуры («АС», «КЖ») сохраняются через `websearch_to_tsquery`.
 */
export function buildAttachmentTsqExpr(query: string): Prisma.Sql {
  const prefixTs = buildPrefixTsQuery(query, ATTACHMENT_PREFIX_MIN_TOKEN_LEN);
  return prefixTs
    ? Prisma.sql`(websearch_to_tsquery('russian', ${query}) || to_tsquery('russian', ${prefixTs}))`
    : Prisma.sql`websearch_to_tsquery('russian', ${query})`;
}

/** Курсор без offset: строгий «после» по (score, type, id) или (дата, type, id). */
export function cursorPredicateSql(cursor: SearchCursor | null): Prisma.Sql {
  if (!cursor) return Prisma.empty;
  if (cursor.kind === 'relevance') {
    return Prisma.sql`WHERE (
      s.score_int < ${cursor.scoreInt}
      OR (
        s.score_int = ${cursor.scoreInt}
        AND (s.source_type > ${cursor.type} OR (s.source_type = ${cursor.type} AND s.source_id > ${cursor.id}::uuid))
      )
    )`;
  }
  return Prisma.sql`WHERE (
    s.source_created_at < ${cursor.createdAtIso}::timestamptz
    OR (
      s.source_created_at = ${cursor.createdAtIso}::timestamptz
      AND (s.source_type > ${cursor.type} OR (s.source_type = ${cursor.type} AND s.source_id > ${cursor.id}::uuid))
    )
  )`;
}
