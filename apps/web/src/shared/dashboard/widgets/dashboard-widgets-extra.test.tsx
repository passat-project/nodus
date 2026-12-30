// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type DashboardWidget, type WidgetQueryPayload } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }));

import {
  findActiveFilterValue,
  getBuilderGroupFilterDimension,
  getMetricFilterDimension,
  removeCrossFilter,
  resolveWidgetFilters,
  toggleCrossFilters,
  type ActiveCrossFilter,
} from '../model/cross-filter.js';
import { DashboardRuntimeProvider } from '../model/dashboard-runtime.js';
import { KpiWidget } from './kpi-widget.js';
import { LeaderboardWidget } from './leaderboard-widget.js';
import { MarkdownWidget } from './markdown-widget.js';
import { MediaLightbox } from './media-lightbox.js';
import { PivotWidget } from './pivot-widget.js';
import { TableWidget } from './table-widget.js';

afterEach(() => {
  cleanup();
  mocks.navigate.mockReset();
});

const BASE_LAYOUT = { x: 0, y: 0, w: 6, h: 4 };

/** Тесты дополнительных виджетов полотна и логики кросс-фильтрации (`cross-filter.ts`). */
describe('dashboard-widgets-extra & cross-filter', () => {
  it('TableWidget рендерит строки, открывает карточку по клику вне редактирования и обрабатывает пустой список', () => {
    const onOpenEntityCard = vi.fn();
    const data: Extract<WidgetQueryPayload, { kind: 'table' }> = {
      kind: 'table',
      columns: [
        { key: 'title', label: 'Задача' },
        { key: 'hours', label: 'Часы' },
      ],
      rows: [
        {
          id: 'task-1',
          entityKind: 'task',
          route: '/tasks/task-1',
          cells: { title: 'Проект ОВ', hours: 12 },
        },
        { id: 'task-2', entityKind: 'task', cells: { title: 'Пустая', hours: null } },
      ],
      total: 10,
    };

    const { rerender } = render(
      <DashboardRuntimeProvider
        value={{ queryPrefix: 't', queryWidget: vi.fn(), onOpenEntityCard }}
      >
        <TableWidget data={data} isEditing={false} />
      </DashboardRuntimeProvider>,
    );
    expect(screen.getByText('Проект ОВ')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
    expect(
      screen.getByText(
        `${ui.reports.labels.tableShownPrefix} 2 ${ui.reports.labels.tableShownOf} 10`,
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByText('Проект ОВ'));
    expect(onOpenEntityCard).toHaveBeenCalledWith('task', 'task-1', '/tasks/task-1');

    rerender(
      <DashboardRuntimeProvider
        value={{ queryPrefix: 't', queryWidget: vi.fn(), onOpenEntityCard }}
      >
        <TableWidget data={{ ...data, rows: [], total: 0 }} isEditing />
      </DashboardRuntimeProvider>,
    );
    expect(screen.queryByText('Проект ОВ')).toBeNull();
    expect(screen.queryByText(ui.reports.labels.tableShownPrefix, { exact: false })).toBeNull();
  });

  it('TableWidget показывает SQL-даты и ISO-время в человекочитаемом виде (BUG-T2-4)', () => {
    const data: Extract<WidgetQueryPayload, { kind: 'table' }> = {
      kind: 'table',
      columns: [
        { key: 'updated', label: 'Обновлено' },
        { key: 'deadline', label: 'Срок' },
      ],
      rows: [
        {
          id: 'page-1',
          entityKind: 'kb_page',
          cells: { updated: '2026-12-28 12:30:20.714+00', deadline: '2026-12-30' },
        },
      ],
      total: 1,
    };
    render(
      <DashboardRuntimeProvider value={{ queryPrefix: 't', queryWidget: vi.fn() }}>
        <TableWidget data={data} isEditing={false} />
      </DashboardRuntimeProvider>,
    );
    expect(screen.queryByText(/12:30:20\.714/)).toBeNull();
    expect(screen.queryByText(/\+00/)).toBeNull();
    expect(screen.getByText(/\d{2}\.\d{2}\.2026, \d{2}:\d{2}/)).toBeTruthy();
    expect(screen.getByText('30.12.2026')).toBeTruthy();
  });

  it('PivotWidget отображает матрицу с итогами и heatmap, поддерживает клик и пустое состояние', () => {
    const onCellClick = vi.fn();
    const widget: Extract<DashboardWidget, { kind: 'pivot' }> = {
      id: 'p-1',
      kind: 'pivot',
      title: 'Матрица',
      layout: BASE_LAYOUT,
      builderQuery: {
        entity: 'tasks',
        measures: [{ fn: 'count' }],
        where: [],
        sortBy: 'value_desc',
        limit: 12,
      },
      period: 'inherit',
      tone: 'chart-2',
      showTotals: true,
      heatmapCells: true,
    };
    const data: Extract<WidgetQueryPayload, { kind: 'pivot' }> = {
      kind: 'pivot',
      unit: 'ч',
      rowLabels: ['Отдел ОВ', 'Отдел ВК'],
      colLabels: ['В работе', 'Готово'],
      cells: [
        [8, null],
        [2, 5],
      ],
      rowTotals: [8, 7],
      colTotals: [10, 5],
      grandTotal: 15,
      warning: 'mixed_currencies',
    };

    const { container, rerender } = render(
      <PivotWidget widget={widget} data={data} isEditing={false} onCellClick={onCellClick} />,
    );
    expect(screen.getByText(ui.reports.builder.mixedCurrenciesWarning)).toBeTruthy();
    expect(screen.getByText('15 ч')).toBeTruthy();
    const cell8 = screen.getByText('8');
    expect(cell8.getAttribute('style')).toContain('color-mix');
    fireEvent.click(cell8);
    expect(onCellClick).toHaveBeenCalledWith('Отдел ОВ', 'В работе');

    rerender(
      <PivotWidget
        widget={widget}
        data={{
          kind: 'pivot',
          rowLabels: [],
          colLabels: [],
          cells: [],
          rowTotals: [],
          colTotals: [],
          grandTotal: 0,
        }}
        isEditing={false}
      />,
    );
    expect(container.querySelector('tfoot')).toBeNull();
  });

  it('MarkdownWidget рендерит note и section_header и вычищает небезопасный HTML', () => {
    const { container, rerender } = render(
      <MarkdownWidget
        widget={{
          id: 'md-1',
          kind: 'markdown',
          title: 'Пояснение',
          layout: BASE_LAYOUT,
          variant: 'note',
          body: '**Важно**<script>window.__xss=1</script>',
        }}
      />,
    );
    expect(screen.getByText('Важно')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();

    rerender(
      <MarkdownWidget
        widget={{
          id: 'md-2',
          kind: 'markdown',
          title: 'Раздел',
          layout: BASE_LAYOUT,
          variant: 'section_header',
          body: '# Итоги квартала',
        }}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Итоги квартала' })).toBeTruthy();
    expect(container.firstElementChild?.className).toContain('justify-center');
  });

  it('MediaLightbox открывается и переключает слайды клавишами ArrowRight, ArrowLeft и Escape', () => {
    const onIndexChange = vi.fn();
    const slides = [
      { id: 's-1', src: '/img/1.png', caption: 'Слайд 1' },
      { id: 's-2', src: '/img/2.png', caption: 'Слайд 2' },
    ];

    render(<MediaLightbox slides={slides} index={0} onIndexChange={onIndexChange} />);
    expect(screen.getByText('Слайд 1')).toBeTruthy();
    expect(screen.getByText('1 / 2')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(onIndexChange).toHaveBeenLastCalledWith(1);
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(onIndexChange).toHaveBeenLastCalledWith(1);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onIndexChange).toHaveBeenLastCalledWith(null);
  });

  it('KpiWidget отображает пороги-светофоры и целевой прогресс-бар', () => {
    render(
      <KpiWidget
        widget={{
          id: 'k-1',
          kind: 'kpi',
          title: 'Выполнение',
          layout: BASE_LAYOUT,
          source: 'tasks',
          metric: 'tasks_completed',
          period: 'inherit',
          tone: 'chart-1',
          icon: 'tasks',
          targetValue: 100,
          thresholds: { good: 80, warn: 50, direction: 'higher_better' },
        }}
        data={{ kind: 'kpi', value: 85, unit: '%', previousValue: 70, deltaPercent: 15 }}
        isEditing={false}
      />,
    );
    expect(screen.getByText('85')).toBeTruthy();
    expect(screen.getByText('85%')).toBeTruthy();
  });

  it('KpiWidget и LeaderboardWidget всегда показывают предупреждение mixed_currencies (включая компактный KPI и KPI с целью, #2040)', () => {
    const kpiBase: Extract<DashboardWidget, { kind: 'kpi' }> = {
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
        widget={kpiBase}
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

    cleanup();
    render(
      <LeaderboardWidget
        widget={{
          id: 'l-money',
          kind: 'leaderboard',
          title: 'Топ по бюджету',
          layout: BASE_LAYOUT,
          source: 'tasks',
          metric: 'tasks_by_assignee',
          period: 'inherit',
          tone: 'chart-1',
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

  it('cross-filter: определяет измерения, переключает фильтры и собирает resolveWidgetFilters', () => {
    expect(getMetricFilterDimension('tasks_by_status')).toBe('taskStatus');
    expect(getMetricFilterDimension('tasks_total')).toBeUndefined();
    expect(getBuilderGroupFilterDimension('assigneeId')).toBe('userId');
    expect(getBuilderGroupFilterDimension('unknown_field')).toBeUndefined();

    const u1 = '00000000-0000-4000-8000-000000000001';
    const f1: ActiveCrossFilter = {
      dimension: 'taskStatus',
      value: 'active',
      label: 'В работе',
      sourceWidgetId: 'w1',
    };
    const f2: ActiveCrossFilter = {
      dimension: 'userId',
      value: u1,
      label: 'Иванов',
      sourceWidgetId: 'w2',
    };
    expect(toggleCrossFilters([], f1, false)).toEqual([f1]);
    expect(toggleCrossFilters([f1], f1, false)).toEqual([]);
    expect(toggleCrossFilters([f1], f2, true)).toEqual([f1, f2]);
    expect(toggleCrossFilters([f1, f2], f1, true)).toEqual([f2]);
    expect(removeCrossFilter([f1, f2], 'taskStatus')).toEqual([f2]);
    expect(findActiveFilterValue([f1, f2], 'userId')).toBe(u1);
    expect(findActiveFilterValue([f1], undefined)).toBeNull();

    const targetKpi: DashboardWidget = {
      id: 'w1',
      kind: 'kpi',
      title: 'KPI',
      layout: BASE_LAYOUT,
      source: 'tasks',
      metric: 'tasks_total',
      period: 'inherit',
      tone: 'chart-1',
      icon: 'tasks',
    };
    const staticWidget: DashboardWidget = {
      id: 'w3',
      kind: 'markdown',
      title: 'Заметка',
      layout: BASE_LAYOUT,
      variant: 'note',
      body: 'текст',
    };
    const customFilter: ActiveCrossFilter = {
      dimension: 'customField',
      value: 'x',
      label: 'cf',
      sourceWidgetId: 'w9',
    };

    expect(resolveWidgetFilters(staticWidget, [f2])).toBeUndefined();
    expect(
      resolveWidgetFilters(targetKpi, [f1, f2, customFilter], { departmentId: 'no-department' }),
    ).toEqual({
      departmentId: 'no-department',
      userId: u1,
    });
  });
});
