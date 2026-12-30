import { describe, expect, it } from 'vitest';
import type { DashboardWidget } from '@nodus/contracts';

import { buildDashboardSnapshotSignature, isLiveLaborWidget } from './use-dashboard-live-sync.js';

const L = { x: 0, y: 0, w: 3, h: 3 };

/** Юнит-тесты классификатора виджетов живых трудозатрат и подписи среза полотна (#2065). */
describe('isLiveLaborWidget и buildDashboardSnapshotSignature (#2065)', () => {
  it('определяет готовые метрики трудозатрат и конструктор по time_entries / tasks.spentHours', () => {
    const laborKpi: DashboardWidget = {
      id: 'k1',
      kind: 'kpi',
      title: 'Сегодня',
      layout: L,
      source: 'tasks',
      metric: 'labor_hours_total',
      period: 'today',
      tone: 'chart-1',
      icon: 'clock',
    };
    const activeTasksKpi: DashboardWidget = {
      id: 'k2',
      kind: 'kpi',
      title: 'В работе',
      layout: L,
      source: 'tasks',
      metric: 'tasks_active',
      period: 'all',
      tone: 'chart-3',
      icon: 'tasks',
    };
    const tableTimeEntries: DashboardWidget = {
      id: 't1',
      kind: 'table',
      title: 'Журнал',
      layout: L,
      period: 'inherit',
      limit: 20,
      builderQuery: {
        entity: 'time_entries',
        measures: [{ fn: 'sum', field: 'minutes' }],
        where: [],
        sortBy: 'value_desc',
        limit: 20,
      },
    };
    const chartSpentHours: DashboardWidget = {
      id: 'c1',
      kind: 'chart',
      title: 'Задачи по часам',
      layout: L,
      source: 'tasks',
      metric: 'tasks_total',
      dataMode: 'builder',
      chartType: 'bar',
      period: 'inherit',
      tone: 'chart-1',
      builderQuery: {
        entity: 'tasks',
        measures: [{ fn: 'sum', field: 'spentHours' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    // Пресет-виджет без трудозатрат, даже если внутри сохранён неактивный builderQuery
    const presetWithStaleBuilder: DashboardWidget = {
      id: 'c2',
      kind: 'chart',
      title: 'Статусы',
      layout: L,
      source: 'tasks',
      metric: 'tasks_by_status',
      dataMode: 'preset',
      chartType: 'bar',
      period: 'inherit',
      tone: 'chart-1',
      builderQuery: {
        entity: 'time_entries',
        measures: [{ fn: 'sum', field: 'minutes' }],
        where: [],
        sortBy: 'value_desc',
        limit: 10,
      },
    };
    const banner: DashboardWidget = {
      id: 'b1',
      kind: 'banner',
      title: 'Баннер',
      layout: L,
      body: 'Текст',
      tone: 'chart-1',
    };

    expect(isLiveLaborWidget(laborKpi)).toBe(true);
    expect(isLiveLaborWidget(activeTasksKpi)).toBe(false);
    expect(isLiveLaborWidget(tableTimeEntries)).toBe(true);
    expect(isLiveLaborWidget(chartSpentHours)).toBe(true);
    expect(isLiveLaborWidget(presetWithStaleBuilder)).toBe(false);
    expect(isLiveLaborWidget(banner)).toBe(false);
  });

  it('buildDashboardSnapshotSignature нормализует порядок фильтров и игнорирует пустые значения', () => {
    const a = buildDashboardSnapshotSignature({
      globalPeriod: 'this_week',
      globalFilterValues: { projectId: 'p1', taskStatus: 'active', userId: undefined },
      crossFilters: [{ dimension: 'projectId', value: 'p1', label: 'П1', sourceWidgetId: 'w1' }],
    });
    const b = buildDashboardSnapshotSignature({
      globalPeriod: 'this_week',
      globalFilterValues: { taskStatus: 'active', projectId: 'p1' },
      crossFilters: [
        { dimension: 'projectId', value: 'p1', label: 'Другая подпись', sourceWidgetId: 'w1' },
      ],
    });
    expect(a).toBe(b);
  });
});
