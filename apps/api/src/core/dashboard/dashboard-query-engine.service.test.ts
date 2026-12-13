import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  type AuthUser,
  type DashboardDocumentV2,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import type { DashboardSourceProvider } from '../ports/dashboard-source.port.js';
import type { DashboardSourceRegistry } from '../ports/dashboard-source.registry.js';
import { DashboardExportXlsxService } from './dashboard-export-xlsx.service.js';
import {
  DashboardQueryEngineService,
  entityToSourceKind,
  resolveQuerySource,
} from './dashboard-query-engine.service.js';

const ACTOR: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'u@nodus.local',
  displayName: 'Иван',
  permissions: [],
};

describe('DashboardQueryEngineService и DashboardExportXlsxService (#1466)', () => {
  it('entityToSourceKind и resolveQuerySource маршрутизируют все 12 сущностей и виды виджетов', () => {
    expect(entityToSourceKind('tasks')).toBe('tasks');
    expect(entityToSourceKind('time_entries')).toBe('tasks');
    expect(entityToSourceKind('projects')).toBe('projects');
    expect(entityToSourceKind('folders')).toBe('projects');
    expect(entityToSourceKind('registry_rows')).toBe('registries');
    expect(entityToSourceKind('letters')).toBe('correspondence');
    expect(entityToSourceKind('transitions')).toBe('workflows');
    expect(entityToSourceKind('users')).toBe('directory');
    expect(entityToSourceKind('absences')).toBe('absences');
    expect(entityToSourceKind('counterparties')).toBe('crm');
    expect(entityToSourceKind('files')).toBe('files');
    expect(entityToSourceKind('kb_pages')).toBe('kb');

    expect(resolveQuerySource({ kind: 'news_feed', channelId: 'c1', limit: 5 })).toBe('chat');
    expect(resolveQuerySource({ kind: 'absences_today', showUpcoming: false, limit: 5 })).toBe(
      'absences',
    );
    expect(resolveQuerySource({ kind: 'birthdays', daysAhead: 7, limit: 5 })).toBe('directory');
    expect(
      resolveQuerySource({
        kind: 'pivot',
        period: '30d',
        builderQuery: {
          entity: 'kb_pages',
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 20,
        },
      }),
    ).toBe('kb');
  });

  it('кэширует ответы per-actor, сбрасывает по invalidateWidgetCache и изолирует таймаут 57014', async () => {
    const okResult: WidgetQueryResult = {
      status: 'ok',
      generatedAt: '2026-12-12T00:00:00Z',
      data: { kind: 'kpi', value: 42, previousValue: null, deltaPercent: null },
    };
    const tasksProvider: DashboardSourceProvider = {
      dashboardSourceKind: 'tasks',
      isAvailable: vi.fn().mockResolvedValue(true),
      execute: vi.fn().mockResolvedValue(okResult),
      executeBuilderQuery: vi
        .fn()
        .mockRejectedValueOnce(
          new DomainException(ErrorCode.REPORT_QUERY_TIMEOUT, 'timeout', undefined, 504),
        )
        .mockResolvedValueOnce(okResult),
      drillDown: vi.fn().mockResolvedValue({ title: 'Задачи', items: [], total: 0 }),
      describeSchema: vi
        .fn()
        .mockResolvedValue([{ entity: 'tasks', label: 'Задачи', available: true, fields: [] }]),
    };
    const chatProvider: DashboardSourceProvider = {
      dashboardSourceKind: 'chat',
      isAvailable: vi.fn().mockResolvedValue(true),
      execute: vi.fn().mockResolvedValue({ status: 'empty', generatedAt: '', data: null }),
      listOpenChannels: vi.fn().mockResolvedValue([{ id: 'ch-1', title: 'Новости' }]),
    };
    const registry = {
      all: () => [tasksProvider, chatProvider],
      get: (kind: string) =>
        kind === 'tasks' ? tasksProvider : kind === 'chat' ? chatProvider : undefined,
    } as unknown as DashboardSourceRegistry;

    const engine = new DashboardQueryEngineService(registry);
    const q = {
      kind: 'kpi' as const,
      source: 'tasks' as const,
      metric: 'tasks_total' as const,
      period: '30d' as const,
    };

    const r1 = await engine.queryWidget(q, ACTOR);
    const r2 = await engine.queryWidget(q, ACTOR);
    expect(r1.status).toBe('ok');
    expect(r2).toEqual(r1);
    expect(tasksProvider.execute).toHaveBeenCalledTimes(1);

    engine.invalidateWidgetCache();
    await engine.queryWidget(q, ACTOR);
    expect(tasksProvider.execute).toHaveBeenCalledTimes(2);

    // Таймаут одного виджета изолируется в `status: 'timeout'` и не кэшируется.
    const tOut = await engine.queryWidget(
      {
        kind: 'table',
        period: '30d',
        limit: 10,
        builderQuery: {
          entity: 'tasks',
          measures: [{ fn: 'count' }],
          where: [],
          sortBy: 'value_desc',
          limit: 10,
        },
      },
      ACTOR,
    );
    expect(tOut.status).toBe('timeout');

    const sources = await engine.getSources(ACTOR);
    expect(sources.openChannels).toHaveLength(1);
    const schema = await engine.getBuilderSchema(ACTOR);
    expect(schema.entities).toHaveLength(1);
    const dd = await engine.drillDownWidget({ query: q, limit: 20 }, ACTOR);
    expect(dd.title).toBe('Задачи');
  });

  it('DashboardExportXlsxService формирует валидный `.xlsx` для KPI, Chart, Leaderboard, Pivot и Table', async () => {
    const results: Record<string, WidgetQueryResult> = {
      kpi: {
        status: 'ok',
        generatedAt: '',
        data: { kind: 'kpi', value: 12, unit: 'шт', previousValue: 10, deltaPercent: 20 },
      },
      chart: {
        status: 'ok',
        generatedAt: '',
        data: {
          kind: 'chart',
          points: [{ key: 'a', label: 'Альфа', value: 5 }],
          categories: ['Альфа'],
          series: [{ key: 's1', label: 'План', values: [5] }],
        },
      },
      leaderboard: {
        status: 'ok',
        generatedAt: '',
        data: {
          kind: 'leaderboard',
          rows: [{ id: 'u1', label: 'Иван', value: 8, sublabel: 'ГИП' }],
        },
      },
      pivot: {
        status: 'ok',
        generatedAt: '',
        data: {
          kind: 'pivot',
          rowLabels: ['Р1'],
          colLabels: ['К1'],
          cells: [[3]],
          rowTotals: [3],
          colTotals: [3],
          grandTotal: 3,
        },
      },
      table: {
        status: 'ok',
        generatedAt: '',
        data: {
          kind: 'table',
          total: 1,
          columns: [{ key: 'title', label: 'Название' }],
          rows: [{ id: 'r1', entityKind: 'task', cells: { title: '=SUM(A1)' } }],
        },
      },
    };
    const engine = {
      queryWidget: vi.fn(
        async (q: { kind: string }) =>
          results[q.kind] ?? { status: 'empty', generatedAt: '', data: null },
      ),
    } as unknown as DashboardQueryEngineService;

    const doc: DashboardDocumentV2 = {
      schemaVersion: 2,
      layoutSettings: { widthMode: 'standard' },
      defaults: { period: '30d' },
      globalFilters: [],
      pages: [
        {
          id: 'main',
          title: 'Основная',
          widgets: [
            {
              id: 'w1',
              kind: 'kpi',
              title: 'Всего задач',
              source: 'tasks',
              metric: 'tasks_total',
              period: 'inherit',
              tone: 'chart-1',
              icon: 'tasks',
              layout: { x: 0, y: 0, w: 3, h: 2 },
            },
            {
              id: 'w2',
              kind: 'chart',
              title: 'Динамика',
              source: 'tasks',
              metric: 'tasks_by_status',
              chartType: 'bar',
              period: 'inherit',
              tone: 'chart-2',
              layout: { x: 3, y: 0, w: 6, h: 4 },
            },
            {
              id: 'w3',
              kind: 'leaderboard',
              title: 'Лидеры',
              source: 'tasks',
              metric: 'labor_by_user',
              period: 'inherit',
              limit: 10,
              tone: 'chart-3',
              layout: { x: 0, y: 4, w: 6, h: 4 },
            },
            {
              id: 'w4',
              kind: 'pivot',
              title: 'Сводная',
              period: 'inherit',
              builderQuery: {
                entity: 'tasks',
                groupBy: { field: 'status' },
                measures: [{ fn: 'count' }],
                where: [],
                sortBy: 'value_desc',
                limit: 20,
              },
              showTotals: true,
              heatmapCells: false,
              tone: 'chart-4',
              layout: { x: 0, y: 8, w: 6, h: 4 },
            },
            {
              id: 'w5',
              kind: 'table',
              title: 'Таблица',
              period: 'inherit',
              builderQuery: {
                entity: 'tasks',
                measures: [{ fn: 'count' }],
                where: [],
                sortBy: 'value_desc',
                limit: 10,
              },
              limit: 10,
              layout: { x: 6, y: 8, w: 6, h: 4 },
            },
          ],
        },
      ],
    };

    const exporter = new DashboardExportXlsxService(engine);
    const buf = await exporter.buildWorkbook({ title: 'Отчёт', document: doc, actor: ACTOR });
    expect(buf.byteLength).toBeGreaterThan(200);
    // ZIP-заголовок `.xlsx` (`PK\x03\x04`).
    expect(buf.subarray(0, 2).toString('utf8')).toBe('PK');
  });
});
