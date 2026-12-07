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
});
