import { ErrorCode, type ListSort } from '@nodus/contracts';
import { z } from 'zod';

import { DomainException } from '../errors/domain-exception.js';
import { fieldSql, type ListExtCursor, type ListSqlContext } from './list-ext-sql.js';

/** Схема декодирования курсора ext-списка: ограничение длины массива и строк (защита от DoS). */
export const extCursorSchema = z
  .object({
    o: z.array(z.union([z.string().max(500), z.number().finite()]).nullable()).max(10),
    id: z.uuid(),
  })
  .strict();

/** Строгий шаблон ISO-8601 (дата или дата-время), совместимый с PostgreSQL `::date`/`::timestamptz`. */
const ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Строгий шаблон десятичного числа (PostgreSQL `numeric` приходит из `$queryRaw` строкой/`Decimal`). */
const NUMERIC_CURSOR_RE = /^-?\d+(?:\.\d+)?$/;

/**
 * Проверяет, что ISO-дата/дата-время существует в календаре (отсекает V8 rollover
 * вроде `2026-02-31` или `2026-04-31`, на которых PostgreSQL падает с `22008`).
 */
function isValidIsoCalendarDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

/**
 * Проверяет соответствие элементов курсора `o` типам колонок сортировки (иначе 400).
 * Защищает `$queryRaw` от 500 PostgreSQL при подмене типов значений в keyset-курсоре.
 * `defaultCasts` задаёт касты для случая `sorts.length === 0` (например `['timestamptz']` у реестров, `[]` у папок).
 */
export function validateExtCursor(
  cursor: ListExtCursor,
  sorts: readonly ListSort[],
  ctx: ListSqlContext,
  defaultCasts: readonly ('text' | 'numeric' | 'timestamptz' | 'date')[] = [],
): void {
  const casts = sorts.length > 0 ? sorts.map((s) => fieldSql(s.field, ctx).cast) : defaultCasts;
  if (cursor.o.length !== casts.length) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor', undefined, 400);
  }
  for (let i = 0; i < casts.length; i += 1) {
    const val = cursor.o[i];
    if (val === null || val === undefined) continue;
    const cast = casts[i];
    if (cast === 'numeric') {
      const validNumber = typeof val === 'number' && Number.isFinite(val);
      const validNumericString = typeof val === 'string' && NUMERIC_CURSOR_RE.test(val);
      if (!validNumber && !validNumericString) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor', undefined, 400);
      }
    }
    if (
      (cast === 'timestamptz' || cast === 'date') &&
      (typeof val !== 'string' || !isValidIsoCalendarDate(val))
    ) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor', undefined, 400);
    }
    if (cast === 'text' && typeof val !== 'string') {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid cursor', undefined, 400);
    }
  }
}
