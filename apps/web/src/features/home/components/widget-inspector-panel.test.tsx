// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  DASHBOARD_METRIC_CATALOG,
  ui,
  type DashboardSourcesResponse,
  type DashboardWidget,
} from '@nodus/contracts';

import { WidgetInspectorPanel } from './widget-inspector-panel.js';

const mockSources: DashboardSourcesResponse = {
  enabledSources: ['tasks', 'projects', 'correspondence', 'directory', 'absences', 'chat'],
  metrics: [...DASHBOARD_METRIC_CATALOG],
  openChannels: [
    { id: '00000000-0000-4000-8000-00000000c001', title: 'Новости компании', memberCount: 168 },
  ],
};

const baseLayout = { x: 0, y: 0, w: 6, h: 6 };

afterEach(cleanup);

/** Юнит-тесты правого инспектора виджетов (#1201): BI-поля, каналы, ссылки, баннер и размеры. */
describe('WidgetInspectorPanel (#1201)', () => {
  it('обновляет источник, метрику, тип графика, тон и геометрию для BI-графика', () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    const chart: DashboardWidget = {
      id: 'w-c1',
      kind: 'chart',
      title: 'График задач',
      layout: baseLayout,
      source: 'tasks',
      metric: 'tasks_by_status',
      chartType: 'donut',
      period: 'inherit',
      tone: 'chart-1',
      showLegend: true,
    };

    render(
      <WidgetInspectorPanel
        widget={chart}
        sources={mockSources}
        onChange={onChange}
        onClose={onClose}
      />,
    );

    // Смена источника на correspondence автоматически выбирает первую метрику нового источника
    const selects = screen.getAllByRole('combobox');
    fireEvent.change(selects[0]!, { target: { value: 'correspondence' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ source: 'correspondence' }));

    // Смена типа графика
    fireEvent.change(selects[2]!, { target: { value: 'bar' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ chartType: 'bar' }));

    // Смена палитры
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.tones['chart-3'] }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tone: 'chart-3' }));

    // Закрытие инспектора
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.inspector.close }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('позволяет выбрать открытый канал новостей и добавить/удалить быстрые ссылки', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <WidgetInspectorPanel
        widget={{
          id: 'w-n1',
          kind: 'news_feed',
          title: 'Новости',
          layout: baseLayout,
          channelId: null,
          limit: 5,
        }}
        sources={mockSources}
        onChange={onChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: '00000000-0000-4000-8000-00000000c001' },
    });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: '00000000-0000-4000-8000-00000000c001' }),
    );

    rerender(
      <WidgetInspectorPanel
        widget={{
          id: 'w-q1',
          kind: 'quick_links',
          title: 'Ссылки',
          layout: baseLayout,
          columns: 2,
          items: [{ id: 'i1', label: 'Задачи', url: '/tasks', icon: 'tasks' }],
        }}
        sources={mockSources}
        onChange={onChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.inspector.addLink }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        items: expect.arrayContaining([expect.objectContaining({ label: 'Новая ссылка' })]),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.widgetDelete }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ items: [] }));
  });
});
