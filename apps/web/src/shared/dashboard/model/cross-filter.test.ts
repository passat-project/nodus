import { describe, expect, it } from 'vitest';
import type { DashboardWidget } from '@nodus/contracts';

import {
  findActiveFilterValue,
  getMetricFilterDimension,
  normalizeCrossFilterValue,
  removeCrossFilter,
  resolveWidgetFilters,
  toggleCrossFilters,
  type ActiveCrossFilter,
} from './cross-filter.js';

const baseLayout = { x: 0, y: 0, w: 4, h: 4 };

describe('cross-filter helpers (#1201)', () => {
  it('возвращает измерение кросс-фильтрации для кликабельных метрик', () => {
    expect(getMetricFilterDimension('tasks_by_status')).toBe('taskStatus');
    expect(getMetricFilterDimension('overtime_by_user')).toBe('userId');
    expect(getMetricFilterDimension('projects_top_hours')).toBe('projectId');
    expect(getMetricFilterDimension('tasks_completed_trend')).toBe('weekStart');
    expect(getMetricFilterDimension('labor_hours_trend')).toBe('weekStart');
    expect(getMetricFilterDimension('letters_trend')).toBe('weekStart');
    expect(getMetricFilterDimension('tasks_active')).toBeUndefined();
  });

  it('поддерживает обычный клик (1 фильтр) и Ctrl+клик (несколько фильтров как в Power BI)', () => {
    const fStatus: ActiveCrossFilter = {
      dimension: 'taskStatus',
      value: 'active',
      label: 'В работе',
      sourceWidgetId: 'chart-status',
    };
    const fProject: ActiveCrossFilter = {
      dimension: 'projectId',
      value: 'p1',
      label: 'ЖК Северный',
      sourceWidgetId: 'chart-projects',
    };
    const fStatusClosed: ActiveCrossFilter = {
      dimension: 'taskStatus',
      value: 'closed',
      label: 'Завершена',
      sourceWidgetId: 'chart-status',
    };

    // Обычный клик выбирает один, повторный снимает.
    const one = toggleCrossFilters([], fStatus, false);
    expect(one).toEqual([fStatus]);
    expect(toggleCrossFilters(one, fStatus, false)).toEqual([]);

    // Ctrl + клик добавляет второе измерение, не сбрасывая первое.
    const two = toggleCrossFilters(one, fProject, true);
    expect(two).toEqual([fStatus, fProject]);
    expect(findActiveFilterValue(two, 'projectId')).toBe('p1');

    // Ctrl + клик по другому значению того же измерения заменяет его, сохраняя остальные.
    const replaced = toggleCrossFilters(two, fStatusClosed, true);
    expect(replaced).toEqual([fProject, fStatusClosed]);

    // Удаление конкретного измерения оставляет остальные.
    expect(removeCrossFilter(replaced, 'projectId')).toEqual([fStatusClosed]);
  });

  it('resolveWidgetFilters исключает фильтр виджета-источника, но применяет остальные активные фильтры', () => {
    const fStatus: ActiveCrossFilter = {
      dimension: 'taskStatus',
      value: 'active',
      label: 'В работе',
      sourceWidgetId: 'chart-status',
    };
    const fProject: ActiveCrossFilter = {
      dimension: 'projectId',
      value: 'p1',
      label: 'ЖК Северный',
      sourceWidgetId: 'chart-projects',
    };
    const sourceChart: DashboardWidget = {
      id: 'chart-status',
      kind: 'chart',
      title: 'Статусы',
      layout: baseLayout,
      source: 'tasks',
      metric: 'tasks_by_status',
      chartType: 'donut',
      period: 'inherit',
      tone: 'chart-1',
    };
    const otherKpi: DashboardWidget = {
      id: 'kpi-tasks',
      kind: 'kpi',
      title: 'Задачи',
      layout: baseLayout,
      source: 'tasks',
      metric: 'tasks_total',
      period: 'inherit',
      tone: 'chart-2',
      icon: 'tasks',
    };
    const banner: DashboardWidget = {
      id: 'banner-1',
      kind: 'banner',
      title: 'Баннер',
      layout: baseLayout,
      body: 'Текст',
      tone: 'chart-1',
    };

    // Источник фильтра taskStatus НЕ фильтруется по taskStatus, но фильтруется по projectId!
    expect(resolveWidgetFilters(sourceChart, [fStatus, fProject])).toEqual({ projectId: 'p1' });
    expect(resolveWidgetFilters(otherKpi, [fStatus, fProject])).toEqual({
      taskStatus: 'active',
      projectId: 'p1',
    });
    expect(resolveWidgetFilters(banner, [fStatus, fProject])).toBeUndefined();
  });

  it('нормализует __empty__ в no-department/no-portfolio и отбрасывает __empty__/__hidden_project__ для UUID-полей (#1616)', () => {
    expect(normalizeCrossFilterValue('departmentId', '__empty__')).toBe('no-department');
    expect(normalizeCrossFilterValue('portfolioId', '__empty__')).toBe('no-portfolio');
    expect(normalizeCrossFilterValue('userId', '__empty__')).toBeNull();
    expect(normalizeCrossFilterValue('projectId', '__empty__')).toBeNull();
    expect(normalizeCrossFilterValue('projectId', '__hidden_project__')).toBeNull();

    // Клик по «Не назначен» (__empty__) на графике сотрудников не добавляет невалидный кросс-фильтр.
    const next = toggleCrossFilters(
      [],
      { dimension: 'userId', value: '__empty__', label: 'Не назначен', sourceWidgetId: 'w1' },
      false,
    );
    expect(next).toEqual([]);
  });
});
