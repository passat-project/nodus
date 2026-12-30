import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import {
  buildBiEntitySchema,
  buildBiFilterClausesSql,
  buildMeasureSql,
  isPgTimeoutError,
  resolveBiField,
  runWithBiTimeout,
  type BiEntitySqlSpec,
} from './bi-query-sql.js';

const cfNumId = '00000000-0000-4000-8000-000000000010';
const cfMoneyId = '00000000-0000-4000-8000-000000000011';
const cfMultiId = '00000000-0000-4000-8000-000000000012';
const indId = '00000000-0000-4000-8000-000000000020';
const ancId = '00000000-0000-4000-8000-000000000030';

const spec: BiEntitySqlSpec = {
  entity: 'tasks',
  label: 'Задачи',
  fromSql: Prisma.sql`"tasks" t`,
  idExpr: Prisma.sql`t."id"`,
  titleExpr: Prisma.sql`t."title"`,
  dateExpr: Prisma.sql`t."created_at"`,
  drilldownEntityKind: 'task',
  columns: {
    status: {
      key: 'status',
      label: 'Статус',
      type: 'enum',
      expr: Prisma.sql`t."status"`,
      groupable: true,
      aggregatable: false,
    },
    planMinutes: {
      key: 'planMinutes',
      label: 'План (ч)',
      type: 'number',
      expr: Prisma.sql`t."plan_minutes"`,
      groupable: false,
      aggregatable: true,
      scaleDivisor: 60,
    },
  },
  cfColumn: Prisma.sql`t."custom_fields"`,
  cfDefs: new Map([
    [cfNumId, { id: cfNumId, name: 'Площадь', type: 'number' }],
    [cfMoneyId, { id: cfMoneyId, name: 'Бюджет', type: 'money' }],
    [cfMultiId, { id: cfMultiId, name: 'Марки', type: 'enum', settings: { multiple: true } }],
  ]),
  indicatorColumn: Prisma.sql`n."indicator_values"`,
  indicatorDefs: new Map([[indId, { id: indId, name: 'Готовность %', kind: 'number' }]]),
  ancestorColumn: Prisma.sql`t."ancestor_map"`,
  ancestorDefs: new Map([[ancId, { kindId: ancId, name: 'Здание' }]]),
};

describe('bi-query-sql (#1466)', () => {
  it('отвергает попытки SQL-инъекции и неизвестные поля с 422 REPORT_QUERY_FIELD_INVALID', () => {
    expect(() => resolveBiField('status; DROP TABLE users;--', spec)).toThrowError(
      expect.objectContaining({ code: ErrorCode.REPORT_QUERY_FIELD_INVALID }),
    );
    expect(() => resolveBiField('cf.00000000-0000-4000-8000-000000009999', spec)).toThrowError(
      expect.objectContaining({ code: ErrorCode.REPORT_QUERY_FIELD_INVALID }),
    );
  });

  it('поддерживает системные поля, cf.* (number/money/multi_select), ind.* и ancestor.*', () => {
    const plan = resolveBiField('planMinutes', spec);
    expect(plan.numericExpr).not.toBeNull();
    expect(plan.scaleDivisor).toBe(60);

    const money = resolveBiField(`cf.${cfMoneyId}`, spec);
    expect(money.type).toBe('money');
    expect(money.currencyExpr).toBeDefined();

    const multi = resolveBiField(`cf.${cfMultiId}`, spec);
    expect(multi.multiSelectJsonExpr).toBeDefined();

    const ind = resolveBiField(`ind.${indId}`, spec);
    expect(ind.numericExpr).not.toBeNull();

    const anc = resolveBiField(`ancestor.${ancId}`, spec);
    expect(anc.label).toBe('Здание');
  });

  it('строит параметризованные предикаты без конкатенации значений', () => {
    const clauses = buildBiFilterClausesSql(
      [
        { kind: 'field', field: `ancestor.${ancId}`, op: 'eq', value: "done' OR '1'='1" },
        { kind: 'field', field: `cf.${cfNumId}`, op: 'gte', value: 100 },
        { kind: 'field', field: `ind.${indId}`, op: 'contains', value: '50%_done' },
      ],
      spec,
    );
    expect(clauses).toHaveLength(3);
    expect(clauses[0]!.values).toContain("done' OR '1'='1");
    expect(clauses[1]!.values).toContain(100);
    expect(clauses[2]!.values).toContain('%50\\%\\_done%');
  });

  it('проверяет числовой тип поля для SUM/AVG', () => {
    expect(() => buildMeasureSql({ fn: 'sum', field: 'status' }, spec)).toThrowError(
      expect.objectContaining({ code: ErrorCode.REPORT_QUERY_FIELD_INVALID }),
    );
    const sum = buildMeasureSql({ fn: 'sum', field: `cf.${cfNumId}` }, spec);
    expect(sum.resolvedField?.key).toBe(`cf.${cfNumId}`);
  });

  it('переводит PostgreSQL 57014 в 504 REPORT_QUERY_TIMEOUT', async () => {
    expect(isPgTimeoutError({ code: '57014' })).toBe(true);
    const prisma = {
      $transaction: vi.fn(async () => {
        throw Object.assign(new Error('canceling statement due to statement timeout'), {
          code: '57014',
        });
      }),
    } as never;

    await expect(runWithBiTimeout(prisma, async () => 1)).rejects.toMatchObject({
      code: ErrorCode.REPORT_QUERY_TIMEOUT,
    });
  });

  it('генерирует схему сущности для конструктора', () => {
    const schema = buildBiEntitySchema(spec);
    expect(schema.entity).toBe('tasks');
    expect(schema.fields.map((f) => f.key)).toEqual([
      'status',
      'planMinutes',
      `cf.${cfNumId}`,
      `cf.${cfMoneyId}`,
      `cf.${cfMultiId}`,
      `ind.${indId}`,
      `ancestor.${ancId}`,
    ]);
  });

  it('поддерживает cf.duration в точных минутах (и where-фильтры в часах), cf.project с маскировкой секретных и подписи user/department/enum/date (#1616, #2070)', () => {
    const cfDurId = '00000000-0000-4000-8000-000000000013';
    const cfProjId = '00000000-0000-4000-8000-000000000014';
    const cfUserId = '00000000-0000-4000-8000-000000000015';
    const cfDeptId = '00000000-0000-4000-8000-000000000016';
    const cfEnumId = '00000000-0000-4000-8000-000000000017';
    const cfDateId = '00000000-0000-4000-8000-000000000018';
    const secretProjectId = '11111111-1111-4111-8111-111111111111';

    const extSpec: BiEntitySqlSpec = {
      ...spec,
      hiddenProjectIds: [secretProjectId],
      cfDefs: new Map([
        [cfDurId, { id: cfDurId, name: 'Трудозатраты', type: 'duration' }],
        [cfProjId, { id: cfProjId, name: 'Проект переработки', type: 'project' }],
        [cfUserId, { id: cfUserId, name: 'Согласующий', type: 'user' }],
        [cfDeptId, { id: cfDeptId, name: 'Отдел', type: 'department' }],
        [cfEnumId, { id: cfEnumId, name: 'Категория', type: 'enum' }],
        [cfDateId, { id: cfDateId, name: 'Дата переработки', type: 'date' }],
      ]),
    };

    const dur = resolveBiField(`cf.${cfDurId}`, extSpec);
    expect(dur.type).toBe('duration');
    expect(dur.isDuration).toBe(true);
    expect(dur.scaleDivisor).toBe(60);
    expect(dur.numericExpr?.sql).not.toContain('/ 60');
    // where-фильтр по duration переводит пользовательские часы в минуты без потери обратной совместимости (#2070).
    const whereSql = buildBiFilterClausesSql(
      [{ kind: 'field', field: `cf.${cfDurId}`, op: 'gte', value: 1.5 }],
      extSpec,
    );
    expect(whereSql[0]?.values).toContain(90);

    const proj = resolveBiField(`cf.${cfProjId}`, extSpec);
    expect(proj.type).toBe('project');
    expect(proj.expr.sql).toContain('__hidden_project__');
    expect(proj.expr.values).toContainEqual([secretProjectId]);
    expect(proj.labelExpr.sql).toContain('Скрытый проект');
    expect(proj.labelExpr.sql).toContain('FROM "projects"');

    const user = resolveBiField(`cf.${cfUserId}`, extSpec);
    expect(user.labelExpr.sql).toContain('FROM "users"');

    const dept = resolveBiField(`cf.${cfDeptId}`, extSpec);
    expect(dept.labelExpr.sql).toContain('FROM "departments"');

    const en = resolveBiField(`cf.${cfEnumId}`, extSpec);
    expect(en.labelExpr.sql).toContain('di."name" FROM "dictionary_items"');
    expect(en.labelExpr.sql).not.toContain('di."label"');
    expect(en.labelForKeyExpr).toBeDefined();

    const dt = resolveBiField(`cf.${cfDateId}`, extSpec);
    expect(dt.type).toBe('date');
    expect(dt.labelExpr.sql).toContain('DD.MM.YYYY');

    // Fail-closed: без явно переданного hiddenProjectIds поле cf.*(project) недоступно в BI и схеме (I8).
    const noHiddenSpec: BiEntitySqlSpec = { ...extSpec, hiddenProjectIds: undefined };
    expect(() => resolveBiField(`cf.${cfProjId}`, noHiddenSpec)).toThrow();
    expect(buildBiEntitySchema(noHiddenSpec).fields.some((f) => f.key === `cf.${cfProjId}`)).toBe(
      false,
    );
  });

  it('поддерживает показатели папок ind.* типа duration в минутах и where-фильтры в часах (#2070)', () => {
    const indDurId = '00000000-0000-4000-8000-000000000019';
    const indSpec: BiEntitySqlSpec = {
      ...spec,
      indicatorDefs: new Map([
        [indDurId, { id: indDurId, name: 'Трудоёмкость', kind: 'duration' }],
      ]),
    };
    const resolved = resolveBiField(`ind.${indDurId}`, indSpec);
    expect(resolved.type).toBe('duration');
    expect(resolved.isDuration).toBe(true);
    expect(resolved.scaleDivisor).toBe(60);
    expect(resolved.numericExpr).not.toBeNull();

    const schemaField = buildBiEntitySchema(indSpec).fields.find(
      (f) => f.key === `ind.${indDurId}`,
    );
    expect(schemaField).toMatchObject({
      valueKind: 'duration',
      groupable: false,
      aggregatable: true,
    });

    const where = buildBiFilterClausesSql(
      [{ kind: 'field', field: `ind.${indDurId}`, op: 'gt', value: 2 }],
      indSpec,
    );
    expect(where[0]?.values).toContain(120);
  });
});
