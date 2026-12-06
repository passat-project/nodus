// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  DASHBOARD_METRIC_CATALOG,
  ui,
  type DashboardSourcesResponse,
  type DashboardWidget,
} from '@nodus/contracts';

import { WidgetInspectorPanel } from './widget-inspector-panel.js';

// Минимальные полифиллы для Radix UI Select в jsdom-среде.
if (!HTMLElement.prototype.hasPointerCapture) {
  HTMLElement.prototype.hasPointerCapture = () => false;
}
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

const mockSources: DashboardSourcesResponse = {
  enabledSources: ['tasks', 'projects', 'correspondence', 'directory', 'absences', 'chat'],
  metrics: [...DASHBOARD_METRIC_CATALOG],
  openChannels: [
    { id: '00000000-0000-4000-8000-00000000c001', title: 'Новости компании', memberCount: 168 },
  ],
};

const baseLayout = { x: 0, y: 0, w: 6, h: 6 };

afterEach(cleanup);

/** Юнит-тесты правого инспектора виджетов (#1201): фирменный Select, тон, канал и баннер. */
describe('WidgetInspectorPanel (#1201)', () => {
  it('обновляет источник, тип графика, тон и закрывает инспектор для BI-графика', () => {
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

    // Открываем фирменный Select «Источник данных» и выбираем «Письма»
    const sourceTrigger = screen.getByRole('combobox', {
      name: ui.home.dashboard.inspector.fieldSource,
    });
    fireEvent.click(sourceTrigger);
    fireEvent.click(screen.getByRole('option', { name: ui.home.dashboard.sources.correspondence }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ source: 'correspondence' }));

    // Смена типа графика через фирменный Select
    const chartTypeTrigger = screen.getByRole('combobox', {
      name: ui.home.dashboard.inspector.fieldChartType,
    });
    fireEvent.click(chartTypeTrigger);
    fireEvent.click(screen.getByRole('option', { name: ui.home.dashboard.chartTypes.bar }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ chartType: 'bar' }));

    // Смена палитры
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.tones['chart-3'] }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tone: 'chart-3' }));

    // Закрытие инспектора
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.inspector.close }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('при смене показателя рейтинга обновляет заголовок и подпись (#1231)', () => {
    const onChange = vi.fn();
    render(
      <WidgetInspectorPanel
        widget={{
          id: 'w-l1',
          kind: 'leaderboard',
          title: ui.home.dashboard.templates.leaderboard.title,
          subtitle: ui.home.dashboard.templates.leaderboard.subtitle,
          layout: baseLayout,
          source: 'tasks',
          metric: 'labor_by_user',
          period: 'inherit',
          limit: 6,
          tone: 'chart-3',
        }}
        sources={mockSources}
        onChange={onChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole('combobox', { name: ui.home.dashboard.inspector.fieldMetric }),
    );
    fireEvent.click(
      screen.getByRole('option', { name: ui.home.dashboard.metrics.projects_top_tasks }),
    );

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        metric: 'projects_top_tasks',
        title: ui.home.dashboard.metrics.projects_top_tasks,
        subtitle: ui.home.dashboard.metricSubtitles.projects_top_tasks,
      }),
    );
  });

  it('не перезаписывает пользовательские заголовок и подпись при смене показателя', () => {
    const onChange = vi.fn();
    render(
      <WidgetInspectorPanel
        widget={{
          id: 'w-l2',
          kind: 'leaderboard',
          title: 'Мой рейтинг',
          subtitle: 'Только для отдела',
          layout: baseLayout,
          source: 'tasks',
          metric: 'labor_by_user',
          period: 'inherit',
          limit: 6,
          tone: 'chart-3',
        }}
        sources={mockSources}
        onChange={onChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole('combobox', { name: ui.home.dashboard.inspector.fieldMetric }),
    );
    fireEvent.click(
      screen.getByRole('option', { name: ui.home.dashboard.metrics.projects_top_tasks }),
    );

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        metric: 'projects_top_tasks',
        title: 'Мой рейтинг',
        subtitle: 'Только для отдела',
      }),
    );
  });

  it('позволяет выбрать открытый канал новостей через Select и настроить текст баннера', () => {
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

    const channelTrigger = screen.getByRole('combobox', {
      name: ui.home.dashboard.inspector.fieldChannel,
    });
    fireEvent.click(channelTrigger);
    fireEvent.click(screen.getByRole('option', { name: 'Новости компании' }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: '00000000-0000-4000-8000-00000000c001' }),
    );

    rerender(
      <WidgetInspectorPanel
        widget={{
          id: 'w-b1',
          kind: 'banner',
          title: 'Объявление',
          layout: baseLayout,
          body: 'Старый текст',
          tone: 'chart-1',
        }}
        sources={mockSources}
        onChange={onChange}
        onClose={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByDisplayValue('Старый текст'), {
      target: { value: 'Новый текст объявления' },
    });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Новый текст объявления' }),
    );
  });

  it('управляет геометрией виджета через пресеты ширины, WCAG-кнопки и ручные поля (WidgetInspectorSize)', () => {
    const onChange = vi.fn();
    const onResizePreset = vi.fn();
    const onMoveStep = vi.fn();
    render(
      <WidgetInspectorPanel
        widget={{
          id: 'w-size',
          kind: 'banner',
          title: 'Объявление',
          layout: { x: 4, y: 2, w: 6, h: 5 },
          body: 'Текст',
          tone: 'chart-1',
        }}
        sources={mockSources}
        onChange={onChange}
        onClose={vi.fn()}
        onResizePreset={onResizePreset}
        onMoveStep={onMoveStep}
      />,
    );

    // Пресет ширины S (3)
    fireEvent.click(screen.getByRole('button', { name: 'S (3)' }));
    expect(onResizePreset).toHaveBeenCalledWith('w-size', 'sm');

    // Клавиатурный/кнопочный сдвиг «Выше» и «Ниже»
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.widgetMoveUp }));
    expect(onMoveStep).toHaveBeenCalledWith('w-size', 'up');
    fireEvent.click(screen.getByRole('button', { name: ui.home.dashboard.widgetMoveDown }));
    expect(onMoveStep).toHaveBeenCalledWith('w-size', 'down');

    // Ручной ввод ширины (x сдвигается, чтобы w+x <= 12) и высоты
    const [widthInput, heightInput] = screen.getAllByRole('spinbutton');
    fireEvent.change(widthInput!, { target: { value: '10' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ layout: { x: 2, y: 2, w: 10, h: 5 } }),
    );
    fireEvent.change(heightInput!, { target: { value: '8' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ layout: { x: 4, y: 2, w: 6, h: 8 } }),
    );
  });

  it('удерживает содержимое на время закрытия и размонтирует после завершения анимации (#1266)', () => {
    vi.useFakeTimers();
    try {
      const widget: DashboardWidget = {
        id: 'w-close',
        kind: 'banner',
        title: 'Важное объявление',
        layout: baseLayout,
        body: 'Текст',
        tone: 'chart-1',
      };
      const { rerender, container } = render(
        <WidgetInspectorPanel
          widget={widget}
          sources={mockSources}
          onChange={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByDisplayValue('Важное объявление')).not.toBeNull();

      // Закрываем инспектор: обёртка уходит в w-0, но поля остаются на время анимации.
      rerender(
        <WidgetInspectorPanel
          widget={null}
          sources={mockSources}
          onChange={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      const aside = container.querySelector('aside')!;
      expect(aside.getAttribute('aria-hidden')).toBe('true');
      expect(aside.className).toContain('w-0');
      expect(screen.getByDisplayValue('Важное объявление')).not.toBeNull();

      // По завершении transition содержимое чисто размонтируется.
      act(() => {
        vi.advanceTimersByTime(260);
      });
      expect(screen.queryByDisplayValue('Важное объявление')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
