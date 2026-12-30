import { describe, expect, it } from 'vitest';
import type { DashboardWidget } from '@nodus/contracts';

import { buildWidgetQuery, canonicalWidgetQueryKey } from './home-dashboard-api.js';

const baseLayout = { x: 0, y: 0, w: 4, h: 4 };

/** Юнит-тесты построения и канонизации BI-запросов виджетов (#1201). */
describe('home-dashboard-api helpers (#1201)', () => {
  it('подставляет глобальный период при inherit и сохраняет явный период виджета', () => {
    const kpiInherit: DashboardWidget = {
      id: 'w1',
      kind: 'kpi',
      title: 'KPI',
      layout: baseLayout,
      source: 'tasks',
      metric: 'tasks_active',
      period: 'inherit',
      tone: 'chart-1',
      icon: 'tasks',
    };
    const chartFixed: DashboardWidget = {
      id: 'w2',
      kind: 'chart',
      title: 'График',
      layout: baseLayout,
      source: 'correspondence',
      metric: 'letters_trend',
      chartType: 'line',
      period: '90d',
      tone: 'chart-2',
      showLegend: false,
    };

    expect(buildWidgetQuery(kpiInherit, '30d')).toEqual({
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_active',
      period: '30d',
    });
    expect(buildWidgetQuery(chartFixed, '7d')).toEqual({
      kind: 'chart',
      source: 'correspondence',
      metric: 'letters_trend',
      period: '90d',
    });
  });

  it('собирает запросы для leaderboard, news_feed, absences_today, birthdays и возвращает null для статических блоков', () => {
    expect(
      buildWidgetQuery(
        {
          id: 'w3',
          kind: 'leaderboard',
          title: 'Топ',
          layout: baseLayout,
          source: 'tasks',
          metric: 'overtime_by_user',
          period: 'inherit',
          limit: 5,
          tone: 'chart-3',
        },
        '365d',
      ),
    ).toEqual({
      kind: 'leaderboard',
      source: 'tasks',
      metric: 'overtime_by_user',
      period: '365d',
      limit: 5,
    });

    expect(
      buildWidgetQuery(
        {
          id: 'w4',
          kind: 'news_feed',
          title: 'Новости',
          layout: baseLayout,
          channelId: null,
          limit: 4,
        },
        '30d',
      ),
    ).toEqual({ kind: 'news_feed', channelId: null, limit: 4 });

    expect(
      buildWidgetQuery(
        {
          id: 'w5',
          kind: 'absences_today',
          title: 'Отсутствия',
          layout: baseLayout,
          showUpcoming: true,
          limit: 6,
        },
        '30d',
      ),
    ).toEqual({ kind: 'absences_today', showUpcoming: true, limit: 6 });

    expect(
      buildWidgetQuery(
        { id: 'w6', kind: 'birthdays', title: 'ДР', layout: baseLayout, daysAhead: 14, limit: 8 },
        '30d',
      ),
    ).toEqual({ kind: 'birthdays', daysAhead: 14, limit: 8 });

    expect(
      buildWidgetQuery(
        {
          id: 'w8',
          kind: 'banner',
          title: 'Баннер',
          layout: baseLayout,
          body: 'Привет',
          tone: 'chart-1',
        },
        '30d',
      ),
    ).toBeNull();
  });

  it('передаёт активные кросс-фильтры в запрос BI-виджета и игнорирует пустые', () => {
    const kpi: DashboardWidget = {
      id: 'w1',
      kind: 'kpi',
      title: 'KPI',
      layout: baseLayout,
      source: 'tasks',
      metric: 'tasks_active',
      period: 'inherit',
      tone: 'chart-1',
      icon: 'tasks',
    };
    expect(buildWidgetQuery(kpi, '30d', { taskStatus: 'active' })).toEqual({
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_active',
      period: '30d',
      filters: { taskStatus: 'active' },
    });
    expect(buildWidgetQuery(kpi, '30d', {})).toEqual({
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_active',
      period: '30d',
    });
  });

  it('не включает визуальный showSparkline в запрос KPI и дедуплицирует одинаковые карточки (#2065)', () => {
    const kpiToday: DashboardWidget = {
      id: 'my-kpi-today',
      kind: 'kpi',
      title: 'Сегодня',
      layout: baseLayout,
      source: 'tasks',
      metric: 'labor_hours_total',
      period: 'today',
      tone: 'chart-1',
      icon: 'clock',
    };
    const kpiPeriod: DashboardWidget = {
      id: 'my-kpi-period',
      kind: 'kpi',
      title: 'За период',
      layout: baseLayout,
      source: 'tasks',
      metric: 'labor_hours_total',
      period: 'inherit',
      tone: 'chart-2',
      icon: 'chart',
      showSparkline: true,
    };

    const qToday = buildWidgetQuery(kpiToday, 'today', undefined, { kind: 'personal' });
    const qPeriod = buildWidgetQuery(kpiPeriod, 'today', undefined, { kind: 'personal' });

    expect(qToday).toEqual({
      kind: 'kpi',
      source: 'tasks',
      metric: 'labor_hours_total',
      period: 'today',
      scopeContext: { kind: 'personal' },
    });
    expect(qPeriod).toEqual(qToday);
    expect(canonicalWidgetQueryKey(qPeriod!)).toBe(canonicalWidgetQueryKey(qToday!));
  });

  it('canonicalWidgetQueryKey даёт одинаковый ключ независимо от порядка полей объекта', () => {
    const a = canonicalWidgetQueryKey({
      kind: 'kpi',
      source: 'tasks',
      metric: 'tasks_active',
      period: '30d',
    });
    const b = canonicalWidgetQueryKey({
      period: '30d',
      metric: 'tasks_active',
      source: 'tasks',
      kind: 'kpi',
    });
    expect(a).toBe(b);
  });
});
