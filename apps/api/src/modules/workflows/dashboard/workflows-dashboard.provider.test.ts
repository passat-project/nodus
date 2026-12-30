import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser, type WidgetQueryBody } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { LetterRefReader } from '../../correspondence/ports/letter-ref-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../../tasks/ports/task-ref-reader.port.js';
import { WorkflowsDashboardProvider } from './workflows-dashboard.provider.js';

const TASK_VIS = '00000000-0000-4000-8000-000000000401';
const TASK_HID = '00000000-0000-4000-8000-000000000402';
const LETTER_VIS = '00000000-0000-4000-8000-000000000403';
const PROJ_VIS = '00000000-0000-4000-8000-000000000404';

const REGULAR_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'user@nodus.local',
  displayName: 'Сотрудник',
  permissions: [],
};

const VIEW_ALL_USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'admin@nodus.local',
  displayName: 'Руководитель с TASK_VIEW_ALL',
  permissions: [Permission.TASK_VIEW_ALL],
};

/** Разворачивает аргументы `$queryRaw` в плоскую пару `{ sql, values }`. */
function captureRaw(first: unknown, ...rest: unknown[]) {
  const q = Array.isArray(first)
    ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest)
    : (first as Prisma.Sql);
  return { sql: q.sql, values: [...q.values] };
}

/** Мок провайдера маршрутов с флагами модулей, read-портами и перехватом SQL. */
function makeProvider(options?: {
  enabledFlags?: Partial<Record<'tasks' | 'correspondence' | 'projects', boolean>>;
  distinctRows?: { entity_kind: string; entity_id: string }[];
  metricRows?: unknown[];
  txRows?: unknown[];
}) {
  const rawQueries: { sql: string; values: unknown[] }[] = [];
  const txQueries: { sql: string; values: unknown[] }[] = [];
  let rawCall = 0;
  const tx = {
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      const captured = captureRaw(first, ...rest);
      txQueries.push(captured);
      if (
        captured.sql.includes('SELECT DISTINCT ON') &&
        !captured.sql.includes('COUNT(*) OVER()')
      ) {
        return Promise.resolve(options?.distinctRows ?? []);
      }
      if (captured.sql.includes('WITH ordered') || captured.sql.includes('COUNT(*)::int AS cnt')) {
        rawCall += 1;
        return Promise.resolve(options?.metricRows ?? [{ cnt: rawCall > 0 ? 3 : 0 }]);
      }
      return Promise.resolve(options?.txRows ?? [{ val: 2, currencies: 0 }]);
    }),
  };
  const prisma = {
    $queryRaw: vi.fn().mockImplementation((first: unknown, ...rest: unknown[]) => {
      const captured = captureRaw(first, ...rest);
      rawQueries.push(captured);
      return Promise.resolve(options?.metricRows ?? [{ cnt: 0 }]);
    }),
    $transaction: vi.fn().mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;

  const flagsMap = { tasks: true, correspondence: true, projects: true, ...options?.enabledFlags };
  const flags = {
    isEnabled: vi.fn().mockImplementation(async (k: keyof typeof flagsMap) => flagsMap[k] ?? false),
  } as unknown as FeatureFlagService;

  const taskRefs = {
    visibleForMany: vi.fn().mockResolvedValue(new Set([TASK_VIS])),
  } as unknown as TaskRefReader;
  const letterRefs = {
    visibleForMany: vi.fn().mockResolvedValue(new Set([LETTER_VIS])),
  } as unknown as LetterRefReader;
  const projectReader = {
    refsFor: vi.fn().mockResolvedValue([{ id: PROJ_VIS, name: 'Проект' }]),
  } as unknown as ProjectReader;

  const provider = new WorkflowsDashboardProvider(
    prisma,
    flags,
    taskRefs,
    letterRefs,
    projectReader,
  );
  return { provider, rawQueries, txQueries, taskRefs, letterRefs, projectReader };
}

/** Юнит-тесты BI-провайдера маршрутов и SLA (#1466, I3/I8/I10). */
describe('WorkflowsDashboardProvider (#1466)', () => {
  it('при выключенных флагах модулей ставит false в SQL и возвращает 0/empty', async () => {
    const { provider, txQueries, taskRefs } = makeProvider({
      enabledFlags: { tasks: false, correspondence: false, projects: false },
      metricRows: [{ cnt: 0 }],
    });

    const ret = await provider.execute(
      { kind: 'kpi', source: 'workflows', metric: 'tasks_return_count', period: '30d' },
      VIEW_ALL_USER,
    );
    expect(ret.status).toBe('ok');
    expect(ret.data).toMatchObject({ kind: 'kpi', value: 0 });
    expect(txQueries[0]?.sql).toContain('false');
    expect(taskRefs.visibleForMany).not.toHaveBeenCalled();

    txQueries.length = 0;
    await provider.executeBuilderQuery(
      {
        kind: 'kpi',
        source: 'workflows',
        metric: 'tasks_return_count',
        period: '30d',
        builderQuery: {
          entity: 'transitions',
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      },
      REGULAR_USER,
    );
    expect(txQueries[0]?.sql).toContain('(false)');
  });

  it('вызывает visibleForMany/refsFor и не позволяет TASK_VIEW_ALL обходить фильтр видимости задач', async () => {
    const distinctRows = [
      { entity_kind: 'task', entity_id: TASK_VIS },
      { entity_kind: 'task', entity_id: TASK_HID },
      { entity_kind: 'letter', entity_id: LETTER_VIS },
      { entity_kind: 'project', entity_id: PROJ_VIS },
    ];
    const { provider, txQueries, taskRefs, letterRefs, projectReader } = makeProvider({
      distinctRows,
      metricRows: [{ stage_name: 'Согласование', avg_minutes: 270 }],
    });

    const chart = await provider.execute(
      { kind: 'chart', source: 'workflows', metric: 'tasks_avg_stage_hours', period: '30d' },
      VIEW_ALL_USER,
    );
    expect(chart.status).toBe('ok');
    expect(chart.data).toMatchObject({
      kind: 'chart',
      valueFormat: 'duration_minutes',
      points: [{ key: 'Согласование', value: 270 }],
    });
    expect(taskRefs.visibleForMany).toHaveBeenCalledWith([TASK_VIS, TASK_HID], VIEW_ALL_USER);
    // В итоговом WHERE переходов есть только TASK_VIS, а TASK_HID отсечён даже для TASK_VIEW_ALL.
    const metricSql = txQueries.find((q) => q.sql.includes('WITH ordered'))!;
    expect(JSON.stringify(metricSql.values)).toContain(TASK_VIS);
    expect(JSON.stringify(metricSql.values)).not.toContain(TASK_HID);

    // В конструкторе опрашиваются все три включённых модуля: tasks, correspondence и projects.
    txQueries.length = 0;
    const bq: WidgetQueryBody = {
      kind: 'kpi',
      source: 'workflows',
      metric: 'tasks_return_count',
      period: '30d',
      builderQuery: {
        entity: 'transitions',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    await provider.execute(bq, REGULAR_USER);
    expect(letterRefs.visibleForMany).toHaveBeenCalledWith([LETTER_VIS], REGULAR_USER);
    expect(projectReader.refsFor).toHaveBeenCalledWith(REGULAR_USER, [PROJ_VIS]);
    const builderSql = txQueries.find((q) => !q.sql.includes('SELECT DISTINCT'))!;
    expect(JSON.stringify(builderSql.values)).toContain(LETTER_VIS);
    expect(JSON.stringify(builderSql.values)).toContain(PROJ_VIS);
  });

  it('поддерживает drillDown и describeSchema для transitions', async () => {
    const { provider, txQueries } = makeProvider({
      distinctRows: [{ entity_kind: 'task', entity_id: TASK_VIS }],
      txRows: [{ cnt: 1 }],
    });
    await provider.drillDown(
      {
        query: { kind: 'kpi', source: 'workflows', metric: 'tasks_return_count', period: '30d' },
        limit: 15,
      },
      REGULAR_USER,
    );
    expect(txQueries).toHaveLength(2);
    const drillSql = txQueries.find((q) => q.sql.includes('COUNT(*) OVER()'))!;
    expect(JSON.stringify(drillSql.values)).toContain(TASK_VIS);

    const schema = await provider.describeSchema();
    expect(schema).toHaveLength(1);
    expect(schema[0]?.entity).toBe('transitions');
    expect(schema[0]?.fields.map((f) => f.key)).toContain('recordKind');
  });

  it('возвращает фактический entityKind (task/project/letter) в таблице и drillDown transitions (#1919)', async () => {
    const distinctRows = [
      { entity_kind: 'task', entity_id: TASK_VIS },
      { entity_kind: 'project', entity_id: PROJ_VIS },
      { entity_kind: 'letter', entity_id: LETTER_VIS },
    ];
    const tableRows = [
      { row_id: TASK_VIS, _total: 3, c_0: 'task' },
      { row_id: PROJ_VIS, _total: 3, c_0: 'project' },
      { row_id: LETTER_VIS, _total: 3, c_0: 'letter' },
    ];
    const { provider } = makeProvider({ distinctRows, txRows: tableRows });

    const tableRes = await provider.executeBuilderQuery(
      {
        kind: 'table',
        period: '30d',
        limit: 10,
        builderQuery: {
          entity: 'transitions',
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
          columns: ['entityKind'],
        },
      },
      REGULAR_USER,
    );
    expect(tableRes.status).toBe('ok');
    expect(tableRes.data?.kind).toBe('table');
    if (tableRes.data?.kind === 'table') {
      expect(tableRes.data.rows.map((r) => ({ id: r.id, entityKind: r.entityKind }))).toEqual([
        { id: TASK_VIS, entityKind: 'task' },
        { id: PROJ_VIS, entityKind: 'project' },
        { id: LETTER_VIS, entityKind: 'letter' },
      ]);
    }

    const drillProvider = makeProvider({
      distinctRows,
      txRows: [
        { id: PROJ_VIS, title: 'Старт → В работе', subtitle: 'Иван', _total: 2 },
        { id: LETTER_VIS, title: 'Новое → Зарегистрировано', subtitle: 'Ольга', _total: 2 },
      ],
    }).provider;
    const drillRes = await drillProvider.drillDown(
      {
        query: {
          kind: 'table',
          period: '30d',
          limit: 10,
          builderQuery: {
            entity: 'transitions',
            measures: [{ fn: 'count' }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
        },
        limit: 10,
      },
      REGULAR_USER,
    );
    expect(drillRes.items.map((item) => ({ id: item.id, entityKind: item.entityKind }))).toEqual([
      { id: PROJ_VIS, entityKind: 'project' },
      { id: LETTER_VIS, entityKind: 'letter' },
    ]);
  });
});
