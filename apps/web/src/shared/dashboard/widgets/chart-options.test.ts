import { describe, expect, it } from 'vitest';
import type { ChartType } from '@nodus/contracts';

import { buildChartOption } from './chart-options.js';
import type { EChartsThemePalette } from './echarts-canvas.js';

const palette: EChartsThemePalette = {
  charts: ['#4b57c8', '#2a8f6f', '#c98520', '#7e4eb3', '#2383a8', '#c65d3b'],
  foreground: '#16233a',
  mutedForeground: '#6b7280',
  border: '#e5e7eb',
  popover: '#fbfaf8',
  popoverForeground: '#16233a',
  card: '#fbfaf8',
  fontFamily: 'Onest',
};

const points = [
  { key: 'active', label: 'В работе <script>x</script>', value: 12, secondaryValue: 15 },
  { key: 'closed', label: 'Завершена', value: 24, secondaryValue: 20 },
];

const ECHARTS_TYPES: readonly Exclude<ChartType, 'horizontal_bar'>[] = [
  'bar',
  'grouped_bar',
  'stacked_bar',
  'stacked_100_bar',
  'line',
  'area',
  'combo',
  'donut',
  'pie',
  'gauge',
  'funnel',
  'heatmap',
  'treemap',
  'scatter',
];

/** Юнит-тесты всех 14 ECharts-типов графиков и XSS-экранирования тултипов (#1201, #1466). */
describe('buildChartOption (#1201, #1466)', () => {
  it('строит валидную конфигурацию для всех 14 ECharts типов графиков без исключений', () => {
    for (const chartType of ECHARTS_TYPES) {
      const option = buildChartOption({
        chartType,
        tone: 'chart-2',
        showLegend: true,
        showValues: true,
        targetValue: 30,
        points,
        unit: ' ч',
        canCrossFilter: true,
        activeKey: 'active',
        palette,
      });
      expect(option.series).toBeDefined();
    }
  });

  it('экранирует HTML-теги в тултипе (защита от XSS)', () => {
    const donut = buildChartOption({
      chartType: 'donut',
      tone: 'chart-2',
      showLegend: true,
      points,
      unit: ' шт.',
      canCrossFilter: true,
      activeKey: 'active',
      palette,
    });
    const formatter = (donut.tooltip as { formatter: (p: unknown) => string }).formatter;
    const html = formatter({ name: points[0]!.label, value: 12, percent: 33 });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('33%');
  });

  it('подписи осей внутри границ, легенда переносится — узкие виджеты (#1538)', () => {
    // Декартовы графики: сетка учитывает подписи осей (containLabel) — текст
    // не заходит на рамку виджета при малой ширине.
    for (const chartType of ['bar', 'line', 'area', 'combo'] as const) {
      const option = buildChartOption({
        chartType,
        tone: 'chart-2',
        showLegend: true,
        points,
        unit: ' ч',
        canCrossFilter: true,
        activeKey: 'active',
        palette,
      }) as { grid: { containLabel?: boolean } };
      expect(option.grid.containLabel).toBe(true);
    }
    // Легенда — scroll-тип: на узком виджете переносится, а не вылезает.
    const donut = buildChartOption({
      chartType: 'donut',
      tone: 'chart-2',
      showLegend: true,
      points,
      unit: ' ч',
      canCrossFilter: true,
      activeKey: 'active',
      palette,
    }) as { legend: { type?: string } };
    expect((donut.legend as { type?: string }).type).toBe('scroll');
  });
});
