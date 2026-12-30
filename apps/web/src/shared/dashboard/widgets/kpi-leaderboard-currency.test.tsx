// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type DashboardWidget } from '@nodus/contracts';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';

afterEach(cleanup);

/** Проверка отображения предупреждения `mixed_currencies` в KPI и Рейтинге (#2040). */
describe('BI-виджеты — предупреждение о смешении валют (#2040)', () => {
  it('KpiWidget всегда показывает предупреждение, в том числе в компактном режиме и с целью', () => {
    const widget: Extract<DashboardWidget, { kind: 'kpi' }> = {
      id: 'k-money',
      kind: 'kpi',
      title: 'Бюджет',
      layout: { x: 0, y: 0, w: 3, h: 2 },
      source: 'tasks',
      metric: 'tasks_total',
      period: 'inherit',
      tone: 'chart-1',
      icon: 'tasks',
      targetValue: 1000,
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
});
