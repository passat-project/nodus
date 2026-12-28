import { Prisma } from '../../generated/prisma/client.js';
import { buildPrefixTsQueryParts, type PrefixTsQueryParts } from './search-compound-tokens.js';

/** Курсор пагинации выдачи единого поиска (relevance или newest). */
export type SearchCursor =
  | { kind: 'relevance'; scoreInt: number; type: string; id: string }
  | { kind: 'newest'; createdAtIso: string; type: string; id: string };

/** Минимальная длина токена для префиксного `:*` в постраничном индексе вложений `file_text_pages` (#1774). */
const ATTACHMENT_PREFIX_MIN_TOKEN_LEN = 3;

/** Минимальная длина токена, для которого при совпадении со стоп-словом допускается префикс через `simple` (#1964). */
const STOPWORD_PREFIX_FALLBACK_MIN_LEN = 3;

/**
 * Собирает SQL-выражение для обычных слов префиксного `tsquery`:
 * если последнее слово запроса (длиной ≥ 3, префикс `:*`) целиком совпало со стоп-словом
 * словаря `russian` (например, пользователь печатает «раз…» для «разработка» или «про…»
 * для «проект»), подставляем `to_tsquery('simple', '<слово>:*')` — это находит длинные
 * проиндексированные лексемы на этот префикс, не возвращая сами одиночные стоп-слова (#1964).
 */
function buildWordsPrefixSqlExpr(wordsExpr: string): Prisma.Sql {
  const parts = wordsExpr.split(' & ');
  const last = parts[parts.length - 1];
  if (last && last.endsWith(':*') && last.length - 2 >= STOPWORD_PREFIX_FALLBACK_MIN_LEN) {
    const tail = Prisma.sql`COALESCE(NULLIF(to_tsquery('russian', ${last}), ''::tsquery), to_tsquery('simple', ${last}))`;
    if (parts.length === 1) return tail;
    const leading = parts.slice(0, -1).join(' & ');
    return Prisma.sql`(to_tsquery('russian', ${leading}) && ${tail})`;
  }
  return Prisma.sql`to_tsquery('russian', ${wordsExpr})`;
}

/**
 * Собирает SQL-часть префиксного `tsquery`: обычные слова проходят через `to_tsquery('russian', ...)`
 * (с защитой последнего стоп-префикса длиной ≥ 3), а составные ASCII-токены с точкой/`@` —
 * через параметризованный `CAST(... AS tsquery)`, чтобы парсер `russian` не дробил частичные
 * email и 1-буквенные TLD (#1801, #1964).
 */
function buildPrefixSqlExpr(parts: PrefixTsQueryParts): Prisma.Sql {
  if (parts.words && parts.literals) {
    return Prisma.sql`(${buildWordsPrefixSqlExpr(parts.words)} && CAST(${parts.literals} AS tsquery))`;
  }
  if (parts.literals) {
    return Prisma.sql`CAST(${parts.literals} AS tsquery)`;
  }
  return buildWordsPrefixSqlExpr(parts.words!);
}

/**
 * Формирует SQL-выражение `tsquery` с поддержкой префиксного поиска по шифрам,
 * кодам, кастомным атрибутам и составным логинам/email/доменам с точкой (#1395, #1801).
 */
export function buildTsqExpr(query: string): Prisma.Sql {
  const parts = buildPrefixTsQueryParts(query);
  return parts
    ? Prisma.sql`(websearch_to_tsquery('russian', ${query}) || ${buildPrefixSqlExpr(parts)})`
    : Prisma.sql`websearch_to_tsquery('russian', ${query})`;
}

/**
 * Точный (не-префиксный) `tsquery` для бонуса за совпадение целой словоформы
 * поверх префиксного `:*` (#1833).
 */
export function buildExactTsqExpr(query: string): Prisma.Sql {
  return Prisma.sql`websearch_to_tsquery('russian', ${query})`;
}

/**
 * Фразовый `tsquery` (`phraseto_tsquery`) для 2–4 обычных слов без операторов websearch (#1833):
 * даёт приоритет документам, где слова запроса стоят подряд (например, «подтверждающие материалы»).
 * Для одиночных слов, длинных фраз и запросов с кавычками/`OR`/`-` возвращает `NULL::tsquery`.
 */
export function buildPhraseTsqExpr(query: string): Prisma.Sql {
  const trimmed = query.trim();
  if (trimmed.includes('"') || /\bOR\b/u.test(trimmed) || /(?:^|\s)-/u.test(trimmed)) {
    return Prisma.sql`NULL::tsquery`;
  }
  const words = trimmed.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length < 2 || words.length > 4) {
    return Prisma.sql`NULL::tsquery`;
  }
  return Prisma.sql`phraseto_tsquery('russian', ${trimmed})`;
}

/**
 * Формирует `tsquery` для постраничного текста вложений `file_text_pages` (#1774, #1801):
 * префиксное расширение `:*` включается только для токенов с ≥ 3 буквенно-цифровыми символами,
 * чтобы короткие 2-буквенные запросы («Ша») не матчили десятки тысяч страниц PDF,
 * при этом точные короткие аббревиатуры («АС», «КЖ») сохраняются через `websearch_to_tsquery`.
 */
export function buildAttachmentTsqExpr(query: string): Prisma.Sql {
  const parts = buildPrefixTsQueryParts(query, ATTACHMENT_PREFIX_MIN_TOKEN_LEN);
  return parts
    ? Prisma.sql`(websearch_to_tsquery('russian', ${query}) || ${buildPrefixSqlExpr(parts)})`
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
