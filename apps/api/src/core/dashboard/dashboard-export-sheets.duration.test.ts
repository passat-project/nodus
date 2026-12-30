import { describe, expect, it } from 'vitest';
import type { WidgetQueryResult } from '@nodus/contracts';

import { formatCfValue } from '../lists/list-cf-format.js';
import { buildWidgetSheet, summarizeExportResult } from './dashboard-export-sheets.js';

describe('dashboard-export-sheets: длительности [h]:mm и «Ч ч М м» (#2070)', () => {
  it('лист «Сводка» форматирует KPI длительности текстом «Ч ч М м»', () => {
    const res: WidgetQueryResult = {
      status: 'ok',
      generatedAt: '2026-12-30T10:00:00.000Z',
      data: {
        kind: 'kpi',
        value: 138,
        valueFormat: 'duration_minutes',
        previousValue: 120,
        deltaPercent: 15,
      },
    };
    expect(summarizeExportResult(res)).toBe('2 ч 18 м');
  });

  it('KPI, Chart (1D и multi-series), Leaderboard, Pivot и Table пишут нативный [h]:mm (minutes / 1440)', () => {
    const kpiSheet = buildWidgetSheet('Сегодня', {
      kind: 'kpi',
      value: 138,
      valueFormat: 'duration_minutes',
      previousValue: null,
      deltaPercent: null,
    });
    expect(kpiSheet?.rows[3]?.[1]).toMatchObject({
      type: Number,
      format: '[h]:mm',
      value: 138 / 1440,
    });
    expect(kpiSheet?.rows[3]?.[2]).toMatchObject({ value: 'ч:мм' });

    const chart1d = buildWidgetSheet('По дням', {
      kind: 'chart',
      valueFormat: 'duration_minutes',
      points: [{ key: '2026-12-29', label: '29.12.2026', value: 138 }],
    });
    expect(chart1d?.rows[2]?.[1]).toMatchObject({ value: 'Время (ч:мм)' });
    expect(chart1d?.rows[3]?.[1]).toMatchObject({
      type: Number,
      format: '[h]:mm',
      value: 138 / 1440,
    });

    const chartMulti = buildWidgetSheet('План vs Факт', {
      kind: 'chart',
      valueFormat: 'duration_minutes',
      categories: ['Иванов'],
      points: [{ key: 'u1', label: 'Иванов', value: 480 }],
      series: [
        { key: 'plan', label: 'План', values: [480], valueFormat: 'duration_minutes' },
        { key: 'fact', label: 'Факт', values: [510], valueFormat: 'duration_minutes' },
      ],
    });
    expect(chartMulti?.rows[3]?.[1]).toMatchObject({ format: '[h]:mm', value: 480 / 1440 });
    expect(chartMulti?.rows[3]?.[2]).toMatchObject({ format: '[h]:mm', value: 510 / 1440 });

    const leader = buildWidgetSheet('Топ задач', {
      kind: 'leaderboard',
      valueFormat: 'duration_minutes',
      rows: [{ id: 't1', label: 'Чертежи', value: 372, valueFormat: 'duration_minutes' }],
    });
    expect(leader?.rows[2]?.[1]).toMatchObject({ value: 'Время (ч:мм)' });
    expect(leader?.rows[3]?.[1]).toMatchObject({ format: '[h]:mm', value: 372 / 1440 });

    const pivot = buildWidgetSheet('Сводная', {
      kind: 'pivot',
      valueFormat: 'duration_minutes',
      rowLabels: ['ГИП'],
      colLabels: ['W52'],
      cells: [[150]],
      rowTotals: [150],
      colTotals: [150],
      grandTotal: 150,
    });
    expect(pivot?.rows[3]?.[1]).toMatchObject({ format: '[h]:mm', value: 150 / 1440 });
    expect(pivot?.rows[3]?.[2]).toMatchObject({ format: '[h]:mm', value: 150 / 1440 });

    const table = buildWidgetSheet('Журнал списаний', {
      kind: 'table',
      total: 1,
      columns: [
        { key: 'taskId', label: 'Задача' },
        { key: 'minutes', label: 'Время', format: 'duration_minutes' },
      ],
      rows: [
        {
          id: 't1',
          entityKind: 'task',
          cells: { taskId: 'Чертежи', minutes: 90 },
        },
      ],
    });
    expect(table?.rows[2]?.[1]).toMatchObject({ value: 'Время (ч:мм)' });
    expect(table?.rows[3]?.[1]).toMatchObject({ format: '[h]:mm', value: 90 / 1440 });
  });

  it('formatCfValue форматирует кастомное поле duration для CSV в «Ч ч М м»', () => {
    expect(
      formatCfValue({ id: 'f1', type: 'duration', settings: {} }, 138, new Map(), {
        true: 'Да',
        false: 'Нет',
      }),
    ).toBe('2 ч 18 м');
  });
});
