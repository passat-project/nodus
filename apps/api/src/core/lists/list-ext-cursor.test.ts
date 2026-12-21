import { describe, expect, it } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';
import type { ListSqlContext } from './list-ext-sql.js';
import { extCursorSchema, validateExtCursor } from './list-ext-cursor.js';

const CF_NUM = '00000000-0000-4000-8000-000000000010';
const CF_TXT = '00000000-0000-4000-8000-000000000011';

const CTX: ListSqlContext = {
  entity: 'folder',
  defs: new Map([
    [CF_NUM, { id: CF_NUM, type: 'number', settings: {} }],
    [CF_TXT, { id: CF_TXT, type: 'text', settings: {} }],
  ]),
  systemExpr: {
    name: { expr: Prisma.sql`n.name`, cast: 'text' },
    createdAt: { expr: Prisma.sql`n.created_at`, cast: 'timestamptz' },
  },
  cfColumn: Prisma.sql`n.custom_fields`,
  idExpr: Prisma.sql`n.id`,
  systemPredicates: {},
};

const ID = '00000000-0000-4000-8000-000000000001';

describe('validateExtCursor', () => {
  it('принимает валидный курсор с числом, датой и текстом', () => {
    const parsed = extCursorSchema.parse({ o: [42, '2026-12-06T10:00:00.000Z', 'А'], id: ID });
    expect(() =>
      validateExtCursor(
        parsed,
        [
          { field: `cf.${CF_NUM}`, dir: 'asc' },
          { field: 'createdAt', dir: 'desc' },
          { field: 'name', dir: 'asc' },
        ],
        CTX,
      ),
    ).not.toThrow();
  });

  it('отклоняет подменённые типы и несовпадающую длину массива 400-й ошибкой', () => {
    expect(() =>
      validateExtCursor(
        { o: ['not-a-number'], id: ID },
        [{ field: `cf.${CF_NUM}`, dir: 'asc' }],
        CTX,
      ),
    ).toThrow('Invalid cursor');
    expect(() =>
      validateExtCursor({ o: ['bad-date'], id: ID }, [{ field: 'createdAt', dir: 'desc' }], CTX),
    ).toThrow('Invalid cursor');
    expect(() =>
      validateExtCursor({ o: [123], id: ID }, [{ field: 'name', dir: 'asc' }], CTX),
    ).toThrow('Invalid cursor');
    expect(() => validateExtCursor({ o: ['extra'], id: ID }, [], CTX, [])).toThrow(
      'Invalid cursor',
    );
    // Календарный rollover V8 (`2026-02-31`, `2026-04-31`) не должен проскакивать в PostgreSQL `22008`.
    expect(() =>
      validateExtCursor(
        { o: ['2026-02-31T00:00:00Z'], id: ID },
        [{ field: 'createdAt', dir: 'desc' }],
        CTX,
      ),
    ).toThrow('Invalid cursor');
    expect(() =>
      validateExtCursor({ o: ['2026-04-31'], id: ID }, [{ field: 'createdAt', dir: 'desc' }], CTX),
    ).toThrow('Invalid cursor');
    // Лишние поля в курсоре отклоняются строгой схемой.
    expect(() => extCursorSchema.parse({ o: [], id: ID, extra: true })).toThrow();
  });

  it('отклоняет смещения таймзоны > ±15:59, невалидное время, datetime для date и не-UUID для uuid (W1-15, W1-19)', () => {
    expect(() =>
      validateExtCursor(
        { o: ['2026-01-01T00:00:00+16:00'], id: ID },
        [{ field: 'createdAt', dir: 'desc' }],
        CTX,
      ),
    ).toThrow('Invalid cursor');
    expect(() =>
      validateExtCursor(
        { o: ['2026-01-01T00:00:00-23:59'], id: ID },
        [{ field: 'createdAt', dir: 'desc' }],
        CTX,
      ),
    ).toThrow('Invalid cursor');
    expect(() =>
      validateExtCursor(
        { o: ['2026-01-01T24:00:00Z'], id: ID },
        [{ field: 'createdAt', dir: 'desc' }],
        CTX,
      ),
    ).toThrow('Invalid cursor');
    // Граничное валидное смещение +15:59 и микросекунды принимаются.
    expect(() =>
      validateExtCursor(
        { o: ['2026-01-01T23:59:59.123456+15:59'], id: ID },
        [{ field: 'createdAt', dir: 'desc' }],
        CTX,
      ),
    ).not.toThrow();
    // Для cast === 'date' допустима только строгая YYYY-MM-DD.
    expect(() => validateExtCursor({ o: ['2026-01-15'], id: ID }, [], CTX, ['date'])).not.toThrow();
    expect(() =>
      validateExtCursor({ o: ['2026-01-15T10:00:00Z'], id: ID }, [], CTX, ['date']),
    ).toThrow('Invalid cursor');
    // Для cast === 'uuid' допустим только UUID.
    expect(() => validateExtCursor({ o: [ID], id: ID }, [], CTX, ['uuid'])).not.toThrow();
    expect(() => validateExtCursor({ o: ['not-a-uuid'], id: ID }, [], CTX, ['uuid'])).toThrow(
      'Invalid cursor',
    );
  });
});
