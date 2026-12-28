import {
  MAX_SMART_SEARCH_TOKENS,
  prepareSmartSearchTokens,
  type SmartSearchToken,
} from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { escapeLikePattern } from '../database/like-pattern.js';

/** Описание SQL-колонки, участвующей в едином умном поиске по спискам (#1964). */
export interface SmartSearchColumn {
  /** SQL-выражение текстового столбца (например, `p.name` или `p.custom_fields ->> 'project_code'`). */
  readonly expr: Prisma.Sql;
  /**
   * Включает дополнительное сопоставление без разделителей (`-`/`/`/`.`/кавычек) через
   * `regexp_replace(..., '[^[:alnum:]]+', '', 'g')` — нужно для шифров, рег. номеров, кодов и УНП
   * (например, `5023` находит `50-23`, `вх 431` находит `Вх-2026/431`).
   */
  readonly compact?: boolean;
}

/** Опции расширения SQL-предиката умного поиска (подзапросы на токен или альтернатива на весь запрос). */
export interface SmartSearchSqlOptions {
  /** Дополнительный `OR`-предикат на каждый токен (например, `EXISTS (...)` по приложенным номерам). */
  readonly extraTokenPredicate?: (token: SmartSearchToken) => Prisma.Sql | null;
  /** Альтернативный `OR`-предикат на весь запрос (например, точный номер задачи или список `counterparty_id`). */
  readonly extraWholeQueryPredicate?: Prisma.Sql | null;
}

/**
 * Единый SQL-предикат умного поиска для серверных списков Nodus (#1964):
 * - многословный поиск в любом порядке (`AND` по токенам из `prepareSmartSearchTokens`);
 * - регистронезависимость и эквивалентность `ё ↔ е` (`replace(lower(...), 'ё', 'е')`);
 * - игнорирование разделителей `-`/`/`/`.`/кавычек для шифров/номеров/кодов (`compact: true`);
 * - обязательное экранирование метасимволов `LIKE` (`%`, `_`, `\`) через `ESCAPE '\'`.
 */
export function buildSmartSearchSql(
  query: string,
  columns: readonly SmartSearchColumn[],
  opts: SmartSearchSqlOptions = {},
): Prisma.Sql {
  const tokens = prepareSmartSearchTokens(query);
  if (tokens.length === 0 || columns.length === 0) {
    return opts.extraWholeQueryPredicate ?? Prisma.sql`true`;
  }

  const tokenClauses = tokens.map((token) => {
    const rawPattern = `%${escapeLikePattern(token.raw)}%`;
    const compactPattern =
      token.compact.length > 0 ? `%${escapeLikePattern(token.compact)}%` : null;
    const orParts: Prisma.Sql[] = [];

    for (const col of columns) {
      const normalizedCol = Prisma.sql`replace(lower(COALESCE(${col.expr}, '')), 'ё', 'е')`;
      orParts.push(Prisma.sql`${normalizedCol} LIKE ${rawPattern} ESCAPE '\\'`);
      if (col.compact && compactPattern) {
        orParts.push(
          Prisma.sql`regexp_replace(${normalizedCol}, '[^[:alnum:]]+', '', 'g') LIKE ${compactPattern} ESCAPE '\\'`,
        );
      }
    }

    const extraToken = opts.extraTokenPredicate?.(token);
    if (extraToken) orParts.push(extraToken);

    return Prisma.sql`(${Prisma.join(orParts, ' OR ')})`;
  });

  const tokensAnd =
    tokenClauses.length === 1
      ? tokenClauses[0]!
      : Prisma.sql`(${Prisma.join(tokenClauses, ' AND ')})`;

  if (opts.extraWholeQueryPredicate) {
    return Prisma.sql`(${tokensAnd} OR (${opts.extraWholeQueryPredicate}))`;
  }
  return tokensAnd;
}

/**
 * Разбивает строку поиска на массив Prisma-условий (`AND` по словам в любом порядке),
 * сохраняя исходный регистр и букву `ё` (так как Prisma `contains`/`string_contains`
 * не нормализует колонку БД через `replace(..., 'ё', 'е')`, #1964).
 * Одиночные знаки пунктуации вроде «—» отбрасываются при наличии буквенно-цифровых токенов.
 */
export function buildSmartSearchPrismaAnd<W>(
  query: string,
  buildTokenWhere: (escapedRaw: string, rawToken: string) => W,
): W[] {
  const rawParts = query.trim().split(/\s+/u).filter(Boolean);
  if (rawParts.length === 0) return [];
  const alnum = rawParts.filter((part) => /[\p{L}\p{N}]/u.test(part));
  const selected = (alnum.length > 0 ? alnum : rawParts).slice(0, MAX_SMART_SEARCH_TOKENS);
  return selected.map((raw) => buildTokenWhere(escapeLikePattern(raw), raw));
}

/** Максимальное допустимое значение PostgreSQL `INT4` (защита от 500 на длинных числах вроде УНП/телефона). */
const MAX_INT4 = 2_147_483_647;

/** Извлекает положительный INT4-номер задачи из запроса («ПП-123», «ПП 123», «123»), иначе `null`. */
export function parseTaskNumberQuery(query: string): number | null {
  const compact = query.trim().replace(/^ПП[-\s]*/iu, '');
  if (!/^\d{1,10}$/u.test(compact)) return null;
  const parsed = Number(compact);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_INT4 ? parsed : null;
}
