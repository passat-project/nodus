import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import type { EChartsThemePalette } from '../../../shared/charts/echarts-canvas.js';
import {
  buildCategoryBarsOption,
  buildMonthlyGrowthOption,
  buildSourceDonutOption,
} from './storage-chart-options.js';

const PALETTE: EChartsThemePalette = {
  foreground: '#111',
  muted: '#f1f3f5',
  mutedForeground: '#666',
  border: '#ddd',
  card: '#fff',
  popover: '#fff',
  popoverForeground: '#111',
  fontFamily: 'Onest',
  charts: ['#0070f3', '#00a86b', '#f5a623', '#e00', '#7928ca', '#50e3c2'],
};

describe('storage-chart-options (#1238)', () => {
  it('buildSourceDonutOption форматирует tooltip с экранированием HTML и затемняет неактивные сегменты', () => {
    const option = buildSourceDonutOption(
      [
        { source: 'direct_chat', bytes: 2048, count: 3 },
        { source: 'task', bytes: 1024, count: 1 },
      ],
      'direct_chat',
      PALETTE,
    );
    const tooltip = option.tooltip as { formatter: (p: unknown) => string };
    const html = tooltip.formatter({
      name: 'Личные <чаты> & "видео"',
      value: 2048,
      percent: 60,
      data: { count: 3 },
    });
    expect(html).toContain('&lt;чаты&gt; &amp; &quot;видео&quot;');
    expect(html).toContain('(60%)');
    expect(html).toContain('· 3');

    const series = (
      option.series as Array<{ data: Array<{ itemStyle: { opacity: number } }> }>
    )[0]!;
    expect(series.data[0]!.itemStyle.opacity).toBe(1);
    expect(series.data[1]!.itemStyle.opacity).toBe(0.25);
  });

  it('buildCategoryBarsOption форматирует tooltip, пустой массив параметров и подписи значений баров', () => {
    const option = buildCategoryBarsOption(
      [
        { category: 'video', bytes: 5_000_000, count: 2 },
        { category: 'archive', bytes: 1_000_000, count: 1 },
      ],
      'video',
      PALETTE,
    );
    const tooltip = option.tooltip as { formatter: (p: unknown[]) => string };
    expect(tooltip.formatter([])).toBe('');
    const html = tooltip.formatter([{ name: 'Видео', value: 5_000_000, data: { count: 2 } }]);
    expect(html).toContain('Видео');
    expect(html).toContain('· 2');

    const series = (
      option.series as Array<{ label: { formatter: (p: { value?: number }) => string } }>
    )[0]!;
    expect(series.label.formatter({ value: 1024 * 1024 })).toContain(ui.common.sizeMb);
  });

  it('сетки декартовых графиков используют outerBoundsContain вместо deprecated containLabel (#1647)', () => {
    const bars = buildCategoryBarsOption(
      [{ category: 'video', bytes: 1, count: 1 }],
      undefined,
      PALETTE,
    ) as {
      grid: { outerBoundsMode?: string; outerBoundsContain?: string; containLabel?: boolean };
    };
    const growth = buildMonthlyGrowthOption([], PALETTE) as typeof bars;
    for (const option of [bars, growth]) {
      expect(option.grid.outerBoundsMode).toBe('same');
      expect(option.grid.outerBoundsContain).toBe('axisLabel');
      expect(option.grid.containLabel).toBeUndefined();
    }
  });

  it('buildMonthlyGrowthOption автоматически выбирает шкалу МБ для объёмов < 1 ГБ и ГБ для ≥ 1 ГБ', () => {
    const smallOpt = buildMonthlyGrowthOption(
      [
        {
          month: '2026-12',
          addedBytes: 10 * 1024 * 1024,
          cumulativeBytes: 10 * 1024 * 1024,
          filesCount: 4,
        },
      ],
      PALETTE,
    );
    const smallAxis = smallOpt.yAxis as { axisLabel: { formatter: (v: number) => string } };
    expect(smallAxis.axisLabel.formatter(10)).toBe(`10 ${ui.common.sizeMb}`);

    const tooltip = smallOpt.tooltip as { formatter: (p: unknown[]) => string };
    expect(tooltip.formatter([])).toBe('');
    expect(
      tooltip.formatter([{ name: '12', data: { rawBytes: 10 * 1024 * 1024, filesCount: 4 } }]),
    ).toContain('· 4');

    const bigOpt = buildMonthlyGrowthOption(
      [
        {
          month: '2026-12',
          addedBytes: 2 * 1024 * 1024 * 1024,
          cumulativeBytes: 2 * 1024 * 1024 * 1024,
          filesCount: 12,
        },
      ],
      PALETTE,
    );
    const bigAxis = bigOpt.yAxis as { axisLabel: { formatter: (v: number) => string } };
    expect(bigAxis.axisLabel.formatter(2)).toBe(`2 ${ui.common.sizeGb}`);
  });
});
