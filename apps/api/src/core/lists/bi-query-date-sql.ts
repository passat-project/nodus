import { Prisma } from '../../generated/prisma/client.js';

/** Год `0001..9999`: PostgreSQL отклоняет год `0000` с `SQLSTATE 22008`. */
const NON_ZERO_YEAR_RE = '(000[1-9]|00[1-9][0-9]|0[1-9][0-9]{2}|[1-9][0-9]{3})';

/**
 * Регулярка календарно валидного префикса `YYYY-MM-DD` (все месяцы, кроме 29 февраля, год >= 0001).
 * Допускает окончание строки либо разделитель времени `T`/пробел.
 */
const VALID_NON_LEAP_DATE_PREFIX_RE = `^${NON_ZERO_YEAR_RE}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8]))($|[T ])`;

/** Регулярка префикса 29 февраля `YYYY-02-29` (год >= 0001; требует проверки високосного года). */
const LEAP_FEB29_PREFIX_RE = `^${NON_ZERO_YEAR_RE}-02-29($|[T ])`;

/** Строгая регулярка чистой ISO-даты `YYYY-MM-DD` (год >= 0001) без постороннего хвоста. */
const STRICT_DATE_ONLY_RE = `^${NON_ZERO_YEAR_RE}-[0-9]{2}-[0-9]{2}$`;

/** Строгая регулярка ISO-даты со временем (год >= 0001, смещение пояса `Z` или `+-HH[:MM]`, вкл. формат PG `+00`/`+03`). */
const STRICT_DATETIME_RE = `^${NON_ZERO_YEAR_RE}-[0-9]{2}-[0-9]{2}[T ]([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]{1,6})?)?(Z|[+-](0[0-9]|1[0-4])(:?[0-5][0-9])?)?$`;

/**
 * Безопасное SQL-выражение преобразования JSONB-строки в `date`:
 * отбрасывает календарно невозможные даты (`2026-02-31`, `2025-02-29`, `2026-04-31`)
 * без падения запроса PostgreSQL с 500, возвращая `NULL`.
 */
export function safeIsoDateExpr(textSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE
    WHEN (${textSql}) ~ ${VALID_NON_LEAP_DATE_PREFIX_RE} THEN left(${textSql}, 10)::date
    WHEN (${textSql}) ~ ${LEAP_FEB29_PREFIX_RE} THEN (
      CASE WHEN ((left(${textSql}, 4)::int % 4 = 0 AND left(${textSql}, 4)::int % 100 <> 0) OR left(${textSql}, 4)::int % 400 = 0)
        THEN left(${textSql}, 10)::date
        ELSE NULL
      END
    )
    ELSE NULL
  END)`;
}

/**
 * Безопасное SQL-выражение преобразования JSONB-строки в `timestamptz`:
 * проверяет календарную валидность даты и строгий формат времени/смещения,
 * чтобы посторонний хвост (например, `'2026-01-01 прим.'`) давал `NULL`, а не 500 PG.
 */
export function safeIsoTimestamptzExpr(textSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE
    WHEN (${textSql}) ~ ${STRICT_DATE_ONLY_RE} OR (${textSql}) ~ ${STRICT_DATETIME_RE} THEN (
      CASE
        WHEN (${textSql}) ~ ${VALID_NON_LEAP_DATE_PREFIX_RE} THEN (${textSql})::timestamptz
        WHEN (${textSql}) ~ ${LEAP_FEB29_PREFIX_RE} THEN (
          CASE WHEN ((left(${textSql}, 4)::int % 4 = 0 AND left(${textSql}, 4)::int % 100 <> 0) OR left(${textSql}, 4)::int % 400 = 0)
            THEN (${textSql})::timestamptz
            ELSE NULL
          END
        )
        ELSE NULL
      END
    )
    ELSE NULL
  END)`;
}

/**
 * Безопасное SQL-выражение приведения даты/времени к локальному `timestamp` в поясе компании
 * для `date_trunc(...)`: чистая дата `YYYY-MM-DD` трактуется как локальная полночь,
 * полный ISO-момент переводится через `AT TIME ZONE`, невалидные строки дают `NULL`.
 */
export function safeIsoTimestampInTzExpr(textSql: Prisma.Sql, tz: string): Prisma.Sql {
  return Prisma.sql`(CASE
    WHEN (${textSql}) ~ ${STRICT_DATE_ONLY_RE} THEN (${safeIsoDateExpr(textSql)})::timestamp
    ELSE (${safeIsoTimestamptzExpr(textSql)} AT TIME ZONE ${tz})
  END)`;
}

/**
 * Безопасное SQL-выражение приведения даты/времени к `timestamptz` с учётом пояса компании:
 * чистая дата `YYYY-MM-DD` трактуется как полночь в поясе `tz` (без сдвига на UTC),
 * полный ISO-момент парсится как `timestamptz`, невалидные строки дают `NULL`.
 */
export function safeIsoTimestamptzInTzExpr(textSql: Prisma.Sql, tz: string): Prisma.Sql {
  return Prisma.sql`(CASE
    WHEN (${textSql}) ~ ${STRICT_DATE_ONLY_RE} THEN ((${safeIsoDateExpr(textSql)})::timestamp AT TIME ZONE ${tz})
    ELSE ${safeIsoTimestamptzExpr(textSql)}
  END)`;
}
