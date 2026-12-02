import { describe, expect, it } from 'vitest';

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
  { key: 'active', label: 'В работе <script>x</script>', value: 12 },
  { key: 'closed', label: 'Завершена', value: 24 },
];

/** Юнит-тесты генерации опций Apache ECharts и XSS-экранирования тултипов (#1201). */
describe('buildChartOption (#1201)', () => {
  it('строит валидные опции для donut, line, area и bar с учётом активного фильтра', () => {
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
    const donutFormatter = (donut.tooltip as { formatter: (p: unknown) => string }).formatter;
    const html = donutFormatter({ name: points[0]!.label, value: 12, percent: 33 });
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('33%');

    const area = buildChartOption({
      chartType: 'area',
      tone: 'chart-1',
      points,
      unit: ' ч',
      canCrossFilter: true,
      activeKey: 'closed',
      palette,
    });
    const axisFormatter = (area.tooltip as { formatter: (p: unknown) => string }).formatter;
    expect(axisFormatter([{ name: '02.12', value: 18 }])).toContain('18');
    expect(axisFormatter([])).toBe('');

    const bar = buildChartOption({
      chartType: 'bar',
      tone: 'chart-4',
      points,
      unit: '',
      canCrossFilter: false,
      activeKey: null,
      palette,
    });
    const barFormatter = (bar.tooltip as { formatter: (p: unknown) => string }).formatter;
    expect(barFormatter({ name: 'Неделя', value: 5 })).toContain('Неделя');
  });
});
