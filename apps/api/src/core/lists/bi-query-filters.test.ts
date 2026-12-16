import { ErrorCode } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../generated/prisma/client.js';
import { DomainException } from '../errors/domain-exception.js';
import {
  buildBiFilterClausesSql,
  buildMeasureSql,
  isPgTimeoutError,
  runWithBiTimeout,
} from './bi-query-filters.js';
import type { BiEntitySqlSpec } from './bi-query-sql.js';

const SPEC: BiEntitySqlSpec = {
  entity: 'tasks',
  label: 'Задачи',
  fromSql: Prisma.sql`"tasks" t`,
  idExpr: Prisma.sql`t."id"`,
  titleExpr: Prisma.sql`t."title"`,
  dateExpr: Prisma.sql`t."created_at"`,
  drilldownEntityKind: 'task',
  columns: {
    typeId: {
      key: 'typeId',
      label: 'Тип',
      type: 'enum',
      expr: Prisma.sql`t."type_id"`,
      groupable: true,
      aggregatable: false,
    },
    stageId: {
      key: 'stageId',
      label: 'Статус',
      type: 'enum',
      expr: Prisma.sql`t."stage_id"`,
      groupable: true,
      aggregatable: false,
    },
    status: {
      key: 'status',
      label: 'Состояние',
      type: 'enum',
      expr: Prisma.sql`t."system_state"`,
      groupable: true,
      aggregatable: false,
    },
    stageOutcome: {
      key: 'stageOutcome',
      label: 'Итог',
      type: 'enum',
      expr: Prisma.sql`ws."outcome"`,
      groupable: true,
      aggregatable: false,
    },
    hours: {
      key: 'hours',
      label: 'Часы',
      type: 'number',
      expr: Prisma.sql`t."hours"`,
      groupable: false,
      aggregatable: true,
    },
    title: {
      key: 'title',
      label: 'Название',
      type: 'text',
      expr: Prisma.sql`t."title"`,
      groupable: false,
      aggregatable: false,
    },
  },
};

describe('bi-query-filters', () => {
  it('строит меры avg/min/max и бросает 422 если не передано поле меры', () => {
    expect(buildMeasureSql({ fn: 'avg', field: 'hours' }, SPEC).sql.strings.join('')).toContain(
      'AVG(',
    );
    expect(buildMeasureSql({ fn: 'min', field: 'hours' }, SPEC).sql.strings.join('')).toContain(
      'MIN(',
    );
    expect(buildMeasureSql({ fn: 'max', field: 'hours' }, SPEC).sql.strings.join('')).toContain(
      'MAX(',
    );
    expect(() => buildMeasureSql({ fn: 'sum' }, SPEC)).toThrow(DomainException);
  });

  it('строит фильтры type_is, type_in (пустой и непустой), stage_is и текстовые сравнения', () => {
    const tp1 = '11111111-1111-4111-8111-111111111111';
    const tp2 = '22222222-2222-4222-8222-222222222222';
    const st1 = '33333333-3333-4333-8333-333333333333';
    const parts = buildBiFilterClausesSql(
      [
        { kind: 'type_is', typeId: tp1 },
        { kind: 'type_in', typeIds: [] },
        { kind: 'type_in', typeIds: [tp1, tp2] },
        { kind: 'stage_is', stageId: st1 },
        { kind: 'system_state', state: 'closed' },
        { kind: 'outcome', outcome: 'success' },
        { kind: 'field', field: 'title' as never, op: 'gte', value: 'A' },
        { kind: 'unknown' as never },
      ],
      SPEC,
    );
    expect(parts).toHaveLength(7);
    expect(parts[0]?.strings.join('')).toContain('::uuid');
    expect(parts[1]?.strings.join('')).toBe('false');
    expect(parts[2]?.strings.join('')).toContain('ANY(');
    expect(parts[2]?.strings.join('')).toContain('::uuid[]');
    expect(parts[3]?.strings.join('')).toContain('stage_id');
    expect(parts[4]?.strings.join('')).toContain('system_state');
    expect(parts[5]?.strings.join('')).toContain('outcome');
    expect(parts[6]?.strings.join('')).toContain('::text');
  });

  it('распознаёт PG statement_timeout и пробрасывает не-таймаутные ошибки', async () => {
    expect(isPgTimeoutError(null)).toBe(false);
    expect(isPgTimeoutError({ code: '57014' })).toBe(true);
    expect(isPgTimeoutError({ message: 'canceling statement due to statement timeout' })).toBe(
      true,
    );

    const timeoutPrisma = {
      $transaction: vi.fn().mockRejectedValue({ meta: { code: '57014' } }),
    };
    await expect(runWithBiTimeout(timeoutPrisma as never, async () => 1)).rejects.toMatchObject({
      code: ErrorCode.REPORT_QUERY_TIMEOUT,
      httpStatus: 504,
    });

    const otherPrisma = {
      $transaction: vi.fn().mockRejectedValue(new Error('boom')),
    };
    await expect(runWithBiTimeout(otherPrisma as never, async () => 1)).rejects.toThrow('boom');
  });
});
