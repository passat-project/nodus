// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type DashboardWidget } from '@nodus/contracts';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';
import { PivotWidget } from './pivot-widget.js';

afterEach(cleanup);

/** Проверка отображения предупреждения `mixed_currencies` и отказа от сложения в KPI, Рейтинге и Pivot (#2040). */
describe('BI-виджеты — предупреждение о смешении валют (#2040)', () => {
  it('KpiWidget при mixed_currencies скрывает смешанную сумму («—»), прогресс цели и светофор', () => {
    const widget: Extract<DashboardWidget, { kind: 'kpi' }> = {
      id: 'k-money',
      kind: 'kpi',
      title: 'Бюджет',
      layout: { x: 0, y: 0, w: 3, h: 4 },
      source: 'tasks',
      metric: 'tasks_total',
      period: 'inherit',
      tone: 'chart-1',
      icon: 'tasks',
      targetValue: 1000,
      thresholds: { good: 400, warn: 200, direction: 'higher_better' },
    };
    render(
      <KpiWidget
        widget={widget}
        data={{
          kind: 'kpi',
          value: 500,
          previousValue: null,
          deltaPercent: null,
          hint: 'Обнаружены разные валюты',
          warning: 'mixed_currencies',
        }}
        isEditing={false}
      />,
    );
    expect(screen.getByTestId('kpi-mixed-currencies-warning').textContent).toContain(
      ui.reports.builder.mixedCurrenciesWarning,
    );
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.queryByText('500')).toBeNull();
    expect(screen.queryByText('50%')).toBeNull();
  });

  it('LeaderboardWidget показывает предупреждение mixed_currencies поверх списка', () => {
    render(
      <LeaderboardWidget
        widget={{
          id: 'l-money',
          kind: 'leaderboard',
          title: 'Топ по бюджету',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          source: 'tasks',
          metric: 'labor_by_user',
          period: 'inherit',
          tone: 'chart-1',
          limit: 10,
        }}
        data={{
          kind: 'leaderboard',
          warning: 'mixed_currencies',
          rows: [{ id: 'p-1', label: 'Проект А', value: 120 }],
        }}
        isEditing={false}
      />,
    );
    expect(screen.getByText(ui.reports.builder.mixedCurrenciesWarning)).toBeTruthy();
  });

  it('PivotWidget при mixed_currencies показывает предупреждение и скрывает суммарные итоги', () => {
    const { container } = render(
      <PivotWidget
        widget={{
          id: 'p-money',
          kind: 'pivot',
          title: 'Сводная',
          layout: { x: 0, y: 0, w: 6, h: 4 },
          builderQuery: {
            entity: 'tasks',
            measures: [{ fn: 'count' }],
            where: [],
            sortBy: 'value_desc',
            limit: 10,
          },
          period: 'inherit',
          tone: 'chart-2',
          showTotals: true,
          heatmapCells: false,
        }}
        data={{
          kind: 'pivot',
          rowLabels: ['Проект А', 'Проект Б'],
          colLabels: ['В работе'],
          cells: [[1250], [400]],
          rowTotals: [0, 0],
          colTotals: [0],
          grandTotal: 0,
          warning: 'mixed_currencies',
        }}
        isEditing={false}
      />,
    );
    expect(screen.getByText(ui.reports.builder.mixedCurrenciesWarning)).toBeTruthy();
    expect(container.querySelector('tfoot')).toBeNull();
    expect(screen.queryByText(ui.reports.labels.pivotTotal)).toBeNull();
  });
});
