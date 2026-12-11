import { Prisma } from '../../generated/prisma/client.js';
import { buildPrefixTsQuery } from './search-text.js';

/** Курсор пагинации выдачи единого поиска (relevance или newest). */
export type SearchCursor =
  | { kind: 'relevance'; scoreInt: number; type: string; id: string }
  | { kind: 'newest'; createdAtIso: string; type: string; id: string };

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
