import { describe, expect, it } from 'vitest';
import type { BiBuilderQuery } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import {
  buildBiCrossFilterClausesSql,
  buildBiPeriodClauseSql,
  resolvePeriodDateField,
} from './bi-query-context-filters.js';
import type { BiEntitySqlSpec } from './bi-query-sql.js';

const cfDateId = '00000000-0000-4000-8000-000000000041';
const cfProjectId = '00000000-0000-4000-8000-000000000042';
const cfTextId = '00000000-0000-4000-8000-000000000043';
const hiddenProjId = '22222222-2222-4222-8222-222222222222';
const openProjId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const deptId = '55555555-5555-4555-8555-555555555555';
const typeId = '66666666-6666-4666-8666-666666666666';

const spec: BiEntitySqlSpec = {
  entity: 'tasks',
  label: 'Задачи',
  fromSql: Prisma.sql`"tasks" t`,
  idExpr: Prisma.sql`t."id"`,
  titleExpr: Prisma.sql`t."title"`,
  dateExpr: Prisma.sql`t."created_at"`,
  drilldownEntityKind: 'task',
  hiddenProjectIds: [hiddenProjId],
  columns: {
    typeId: {
      key: 'typeId',
      label: 'Тип',
      type: 'type',
      expr: Prisma.sql`t."type_id"`,
      groupable: true,
      aggregatable: false,
    },
    status: {
      key: 'status',
      label: 'Статус',
      type: 'enum',
      expr: Prisma.sql`t."system_state"`,
      groupable: true,
      aggregatable: false,
    },
    priority: {
      key: 'priority',
      label: 'Приоритет',
      type: 'enum',
      expr: Prisma.sql`t."priority"`,
      groupable: true,
      aggregatable: false,
    },
    assignee: {
      key: 'assignee',
      label: 'Исполнитель',
      type: 'user',
      expr: Prisma.sql`t."assignee_id"`,
      groupable: true,
      aggregatable: false,
    },
    creator: {
      key: 'creator',
      label: 'Постановщик',
      type: 'user',
      expr: Prisma.sql`t."creator_id"`,
      groupable: true,
      aggregatable: false,
    },
    creatorDepartment: {
      key: 'creatorDepartment',
      label: 'Подразделение',
      type: 'department',
      expr: Prisma.sql`u_cr."department_id"`,
      groupable: true,
      aggregatable: false,
    },
    projectId: {
      key: 'projectId',
      label: 'Проект',
      type: 'project',
      expr: Prisma.sql`t."project_id"`,
      groupable: true,
      aggregatable: false,
    },
  },
  cfColumn: Prisma.sql`t."custom_fields"`,
  cfDefs: new Map([
    [cfDateId, { id: cfDateId, name: 'Дата переработки', type: 'date' }],
    [cfProjectId, { id: cfProjectId, name: 'Проект переработки', type: 'project' }],
    [cfTextId, { id: cfTextId, name: 'Примечание', type: 'text' }],
  ]),
};

const baseBq: BiBuilderQuery = {
  entity: 'tasks',
  measures: [{ fn: 'count' }],
  where: [],
  sortBy: 'value_desc',
  limit: 12,
};

describe('bi-query-context-filters (#1616)', () => {
  it('resolvePeriodDateField и buildBiPeriodClauseSql используют cf.<date> как календарную дату без сдвига пояса', () => {
    const bq: BiBuilderQuery = { ...baseBq, dateField: `cf.${cfDateId}` };
    const target = resolvePeriodDateField(bq, spec);
    expect(target?.isDateOnlyCf).toBe(true);

    // Границы декабря в поясе Europe/Minsk: 2026-11-30T21:00Z .. 2026-12-31T20:59:59.999Z.
    const bounds = {
      from: new Date('2026-11-30T21:00:00.000Z'),
      to: new Date('2026-12-31T20:59:59.999Z'),
      prevFrom: null,
      prevTo: null,
      days: 31,
    };
    const clause = buildBiPeriodClauseSql(bounds, bq, spec);
    expect(clause?.sql).toContain('::date');
    expect(clause?.values).toContain('2026-12-01');
    expect(clause?.values).toContain('2026-12-31');
  });

  it('buildBiCrossFilterClausesSql применяет фильтры типа, сотрудника, отдела и cf.<project> с защитой скрытого проекта', () => {
    const bq: BiBuilderQuery = {
      ...baseBq,
      groupBy: { field: `cf.${cfProjectId}` },
    };
    const clauses = buildBiCrossFilterClausesSql(
      {
        taskTypeId: typeId,
        userId,
        departmentId: deptId,
        projectId: openProjId,
        customFilters: { [`cf.${cfTextId}`]: 'Срочно' },
      },
      spec,
      bq,
    );
    expect(clauses.length).toBe(5);
    const combinedSql = clauses.map((c) => c.sql).join(' ');
    expect(combinedSql).toContain('t."type_id"');
    expect(combinedSql).toContain('t."creator_id"');
    expect(combinedSql).toContain('u_cr."department_id"');
    expect(combinedSql).toContain('t."custom_fields"');

    // Попытка отфильтровать по скрытому секретному проекту даёт false (I8).
    const hiddenClauses = buildBiCrossFilterClausesSql({ projectId: hiddenProjId }, spec, bq);
    expect(hiddenClauses).toHaveLength(1);
    expect(hiddenClauses[0]!.sql).toBe('false');

    // Для KPI-виджета без groupBy фильтр projectId также подхватывает cf.<project> (фолбэк).
    const kpiClauses = buildBiCrossFilterClausesSql({ projectId: openProjId }, spec, baseBq);
    expect(kpiClauses).toHaveLength(1);
    expect(kpiClauses[0]!.sql).toContain('t."custom_fields"');
    expect(kpiClauses[0]!.sql).toContain('t."project_id"');
  });

  it('при groupBy = creator фильтр userId бьёт строго в creator, а no-department проверяет IS NULL', () => {
    const bq: BiBuilderQuery = { ...baseBq, groupBy: { field: 'creator' } };
    const clauses = buildBiCrossFilterClausesSql(
      { userId, departmentId: 'no-department', weekStart: '2026-12-07' },
      spec,
      bq,
    );
    expect(clauses).toHaveLength(3);
    expect(clauses[0]!.sql).toContain('t."creator_id"');
    expect(clauses[0]!.sql).not.toContain('t."assignee_id"');
    expect(clauses[1]!.sql).toContain('IS NULL');
    expect(clauses[2]!.sql).toContain('t."created_at"');
  });

  it('не создаёт оракул секретного UUID через filters.projectId для projects/letters и нечувствителен к регистру UUID (#1616)', () => {
    // 1) Для сущности `projects` (без `columns.projectId`) фильтр бьёт по `idExpr` — и скрытый, и чужой UUID отсекаются одинаково.
    const projectsSpec: BiEntitySqlSpec = {
      entity: 'projects',
      label: 'Проекты',
      fromSql: Prisma.sql`"projects" p`,
      idExpr: Prisma.sql`p."id"`,
      titleExpr: Prisma.sql`p."name"`,
      dateExpr: Prisma.sql`p."created_at"`,
      drilldownEntityKind: 'project',
      columns: {},
      hiddenProjectIds: [hiddenProjId],
    };
    const projOpen = buildBiCrossFilterClausesSql({ projectId: openProjId }, projectsSpec, {
      ...baseBq,
      entity: 'projects',
    });
    expect(projOpen).toHaveLength(1);
    expect(projOpen[0]!.sql).toContain('p."id"');

    // Регистронезависимое попадание секретного UUID (в верхнем регистре) при наличии matcher даёт false.
    const projSecretUpper = buildBiCrossFilterClausesSql(
      { projectId: hiddenProjId.toUpperCase() },
      projectsSpec,
      { ...baseBq, entity: 'projects' },
    );
    expect(projSecretUpper).toHaveLength(1);
    expect(projSecretUpper[0]!.sql).toBe('false');

    // 2) Для сущности `letters` без `columns.projectId` и без `cf.*(project)` фильтр неприменим (no-op) и для секретного, и для неизвестного UUID.
    const lettersSpec: BiEntitySqlSpec = {
      entity: 'letters',
      label: 'Письма',
      fromSql: Prisma.sql`"letters" l`,
      idExpr: Prisma.sql`l."id"`,
      titleExpr: Prisma.sql`l."subject"`,
      dateExpr: Prisma.sql`l."created_at"`,
      drilldownEntityKind: 'letter',
      columns: {},
      hiddenProjectIds: [hiddenProjId],
    };
    const letterSecret = buildBiCrossFilterClausesSql({ projectId: hiddenProjId }, lettersSpec, {
      ...baseBq,
      entity: 'letters',
    });
    const letterUnknown = buildBiCrossFilterClausesSql({ projectId: openProjId }, lettersSpec, {
      ...baseBq,
      entity: 'letters',
    });
    expect(letterSecret).toEqual([]);
    expect(letterUnknown).toEqual([]);
  });
});
