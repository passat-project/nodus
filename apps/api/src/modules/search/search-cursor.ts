import { z } from 'zod';
import { searchSourceTypeSchema, type SearchSort, type SearchSourceType } from '@nodus/contracts';

import { decodeCursor, encodeCursor } from '../../core/pagination/cursor.util.js';
import type { SearchCursor } from './search-query.sql.js';
import type { SearchResultRow } from './search.repository.js';

/**
 * Курсор выдачи (#952, Р7): relevance — `(scoreInt, type, id)`, newest —
 * `(sourceCreatedAt, type, id)`. Float в курсоре не используется (дрейф
 * сравнения): scoreInt целочисленный. Тип и id — tiebreak для
 * детерминированного порядка.
 *
 * Дата в курсоре — точная ISO-строка из БД с микросекундами (#1328): JS
 * Date хранит только мс, и курсор в мс на границе страницы терял строки
 * той же миллисекунды (`<` отсекал хвост `…,123456Z`). Старые курсы в мс
 * читаются — сравнение в SQL по-прежнему корректно, просто грубее.
 * Регэксп дополняет `z.iso.datetime()`: ограничивает доли секунды до мкс
 * (≤ 6 знаков), требует `Z` и отсекает год `0000` (невалидный для PG timestamptz).
 */
const NEWEST_CURSOR_RE = /^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

const relevanceCursorSchema = z.object({
  s: z.number().int().min(0).max(100000),
  t: searchSourceTypeSchema,
  i: z.uuid(),
});

const newestCursorSchema = z.object({
  c: z.iso.datetime().regex(NEWEST_CURSOR_RE),
  t: searchSourceTypeSchema,
  i: z.uuid(),
});

export function decodeSearchCursor(raw: string | undefined, sort: SearchSort): SearchCursor | null {
  if (!raw) return null;
  if (sort === 'newest') {
    const parsed = decodeCursor(raw, newestCursorSchema);
    return { kind: 'newest', createdAtIso: parsed.c, type: parsed.t, id: parsed.i };
  }
  const parsed = decodeCursor(raw, relevanceCursorSchema);
  return { kind: 'relevance', scoreInt: parsed.s, type: parsed.t, id: parsed.i };
}

/** Курсор «после последней строки страницы». */
export function encodeSearchCursor(row: SearchResultRow, sort: SearchSort): string {
  const type: SearchSourceType = row.source_type;
  if (sort === 'newest') {
    // Точные микросекунды из БД (#1328); без колонки (семантические строки
    // в памяти) — прежнее поведение через Date (мс).
    const createdAt = row.source_created_at_iso ?? row.source_created_at.toISOString();
    return encodeCursor({ c: createdAt, t: type, i: row.source_id });
  }
  return encodeCursor({ s: row.score_int, t: type, i: row.source_id });
}
