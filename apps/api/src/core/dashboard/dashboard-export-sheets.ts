import type { Cell, Row, SheetData } from 'write-excel-file/node';
import {
  formatDurationMinutes,
  type DashboardCrossFilters,
  type DashboardCustomRange,
  type DashboardPeriod,
  type DashboardScopeContext,
  type DashboardWidget,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import {
  columnLetter,
  xlsxDurationCell,
  xlsxHeaderCell,
  xlsxNumberCell,
  xlsxTableDurationCell,
  xlsxTableNumberCell,
  xlsxTableTextCell,
  xlsxTextCell,
  xlsxTitleCell,
} from '../export/xlsx-format.js';

/** Собирает серверный `WidgetQueryBody` для пересчёта виджета при экспорте `.xlsx` (#1466). */
export function buildServerWidgetQuery(
  widget: DashboardWidget,
  globalPeriod: DashboardPeriod,
  customRange: DashboardCustomRange | undefined,
  globalFilters: DashboardCrossFilters | undefined,
  scopeContext: DashboardScopeContext | undefined,
): WidgetQueryBody | null {
  const resolvePeriod = (p: string): DashboardPeriod =>
    p === 'inherit' ? globalPeriod : (p as DashboardPeriod);

  const common = {
    ...(customRange ? { customRange } : {}),
    ...(globalFilters ? { filters: globalFilters } : {}),
    ...(scopeContext ? { scopeContext } : {}),
  };

  switch (widget.kind) {
    case 'kpi':
      return {
        kind: 'kpi',
        source: widget.source,
        metric: widget.metric,
        ...(widget.dataMode === 'builder' && widget.builderQuery
          ? { builderQuery: widget.builderQuery }
          : {}),
        period: resolvePeriod(widget.period),
        ...common,
      };
    case 'chart':
      return {
        kind: 'chart',
        source: widget.source,
        metric: widget.metric,
        ...(widget.dataMode === 'builder' && widget.builderQuery
          ? { builderQuery: widget.builderQuery }
          : {}),
        period: resolvePeriod(widget.period),
        ...common,
      };
    case 'leaderboard':
      return {
        kind: 'leaderboard',
        source: widget.source,
        metric: widget.metric,
        ...(widget.dataMode === 'builder' && widget.builderQuery
          ? { builderQuery: widget.builderQuery }
          : {}),
        period: resolvePeriod(widget.period),
        limit: widget.limit,
        ...common,
      };
    case 'pivot':
      return {
        kind: 'pivot',
        builderQuery: widget.builderQuery,
        period: resolvePeriod(widget.period),
        ...common,
      };
    case 'table':
      return {
        kind: 'table',
        builderQuery: widget.builderQuery,
        period: resolvePeriod(widget.period),
        limit: widget.limit,
        ...common,
      };
    default:
      return null;
  }
}

const WIDGET_KIND_LABELS: Record<DashboardWidget['kind'], string> = {
  kpi: 'Показатель',
  chart: 'График',
  leaderboard: 'Рейтинг',
  pivot: 'Сводная таблица',
  table: 'Таблица',
  media: 'Медиа',
  news_feed: 'Новости',
  absences_today: 'Отсутствия',
  birthdays: 'Дни рождения',
  calendar_today: 'Сегодня в календаре',
  banner: 'Баннер',
  markdown: 'Текст',
};

/** Человекочитаемое название типа виджета для листа «Сводка». */
export function widgetKindLabel(kind: DashboardWidget['kind']): string {
  return WIDGET_KIND_LABELS[kind];
}

const EXPORT_STATUS_LABELS: Record<WidgetQueryResult['status'], string> = {
  ok: 'Данные готовы',
  empty: 'Нет данных',
  no_access: 'Нет доступа',
  module_disabled: 'Модуль выключен',
  channel_unavailable: 'Канал недоступен',
  timeout: 'Превышено время расчёта',
};

/** Человекочитаемый статус расчёта виджета для листа «Сводка». */
export function exportStatusLabel(status: WidgetQueryResult['status']): string {
  return EXPORT_STATUS_LABELS[status];
}

/** Краткое итоговое значение результата виджета для листа «Сводка». */
export function summarizeExportResult(res: WidgetQueryResult): string {
  if (res.status !== 'ok' || !res.data) return '—';
  const d = res.data;
  switch (d.kind) {
    case 'kpi':
      if (d.valueFormat === 'duration_minutes') return formatDurationMinutes(d.value);
      return d.unit ? `${d.value} ${d.unit}` : String(d.value);
    case 'chart':
      return `Точек: ${d.points.length}`;
    case 'leaderboard':
      return `Строк: ${d.rows.length}`;
    case 'pivot':
      return `${d.rowLabels.length} × ${d.colLabels.length}`;
    case 'table':
      return `Записей: ${d.total}`;
    default:
      return '—';
  }
}

/** Ячейка значения таблицы: для длительностей — нативный `[h]:mm`, иначе число (#2070). */
function metricTableCell(value: number, isDuration: boolean): Cell {
  return isDuration ? xlsxTableDurationCell(value) : xlsxTableNumberCell(value);
}

/** Заголовок колонки значений с учётом формата длительности или единицы измерения. */
function metricValueHeader(isDuration: boolean, unit?: string): string {
  if (isDuration) return 'Время (ч:мм)';
  return unit ? `Значение (${unit})` : 'Значение';
}

/** Строит данные листа Excel для конкретного ответа виджета. */
export function buildWidgetSheet(
  title: string,
  data: NonNullable<WidgetQueryResult['data']>,
): { rows: SheetData; columns: { width: number }[]; filterRange: string | null } | null {
  if (data.kind === 'chart') {
    const isDurationChart = data.valueFormat === 'duration_minutes';
    if (data.series && data.series.length > 0 && data.categories && data.categories.length > 0) {
      const header: Cell[] = [
        xlsxHeaderCell('Категория'),
        ...data.series.map((s) => xlsxHeaderCell(s.label)),
      ];
      const rows: Row[] = [
        [xlsxTitleCell(title)],
        [],
        header,
        ...data.categories.map((cat, idx) => [
          xlsxTableTextCell(cat),
          ...data.series!.map((s) =>
            metricTableCell(
              s.values[idx] ?? 0,
              s.valueFormat === 'duration_minutes' || isDurationChart,
            ),
          ),
        ]),
      ];
      return {
        rows,
        columns: [{ width: 32 }, ...data.series.map(() => ({ width: 16 }))],
        filterRange: `A3:${columnLetter(header.length)}${3 + data.categories.length}`,
      };
    }
    const rows: Row[] = [
      [xlsxTitleCell(title)],
      [],
      [xlsxHeaderCell('Категория'), xlsxHeaderCell(metricValueHeader(isDurationChart, data.unit))],
      ...data.points.map((p) => [
        xlsxTableTextCell(p.label),
        metricTableCell(p.value, isDurationChart),
      ]),
    ];
    return {
      rows,
      columns: [{ width: 36 }, { width: 18 }],
      filterRange: data.points.length > 0 ? `A3:B${3 + data.points.length}` : null,
    };
  }

  if (data.kind === 'leaderboard') {
    const isDuration = data.valueFormat === 'duration_minutes';
    const rows: Row[] = [
      [xlsxTitleCell(title)],
      [],
      [
        xlsxHeaderCell('Участник / Элемент'),
        xlsxHeaderCell(metricValueHeader(isDuration, data.unit)),
      ],
      ...data.rows.map((item) => [
        xlsxTableTextCell(item.label),
        metricTableCell(item.value, item.valueFormat === 'duration_minutes' || isDuration),
      ]),
    ];
    return {
      rows,
      columns: [{ width: 36 }, { width: 18 }],
      filterRange: data.rows.length > 0 ? `A3:B${3 + data.rows.length}` : null,
    };
  }

  if (data.kind === 'pivot') {
    const isDuration = data.valueFormat === 'duration_minutes';
    const header: Cell[] = [
      xlsxHeaderCell('Разрез'),
      ...data.colLabels.map((c) => xlsxHeaderCell(c)),
      xlsxHeaderCell(isDuration ? 'Итого (ч:мм)' : 'Итого'),
    ];
    const rows: Row[] = [
      [xlsxTitleCell(title)],
      [],
      header,
      ...data.rowLabels.map((r, rIdx) => {
        const vals = data.cells[rIdx] ?? [];
        const total = data.rowTotals[rIdx] ?? vals.reduce<number>((acc, v) => acc + (v ?? 0), 0);
        return [
          xlsxTableTextCell(r),
          ...data.colLabels.map((_, cIdx) => {
            const v = vals[cIdx];
            return v === null || v === undefined
              ? xlsxTableTextCell('—')
              : metricTableCell(v, isDuration);
          }),
          isDuration ? xlsxDurationCell(total) : xlsxNumberCell(total),
        ];
      }),
    ];
    return {
      rows,
      columns: [{ width: 30 }, ...data.colLabels.map(() => ({ width: 14 })), { width: 16 }],
      filterRange:
        data.rowLabels.length > 0
          ? `A3:${columnLetter(header.length)}${3 + data.rowLabels.length}`
          : null,
    };
  }

  if (data.kind === 'table') {
    const header = data.columns.map((c) =>
      xlsxHeaderCell(c.format === 'duration_minutes' ? `${c.label} (ч:мм)` : c.label),
    );
    const rows: Row[] = [
      [xlsxTitleCell(title)],
      [],
      header,
      ...data.rows.map((row) =>
        data.columns.map((col) => {
          const val = row.cells[col.key];
          if (typeof val === 'number')
            return metricTableCell(val, col.format === 'duration_minutes');
          return xlsxTableTextCell(val === null || val === undefined ? '—' : String(val));
        }),
      ),
    ];
    return {
      rows,
      columns: data.columns.map(() => ({ width: 24 })),
      filterRange:
        data.rows.length > 0
          ? `A3:${columnLetter(Math.max(1, header.length))}${3 + data.rows.length}`
          : null,
    };
  }

  if (data.kind === 'kpi') {
    const isDuration = data.valueFormat === 'duration_minutes';
    return {
      rows: [
        [xlsxTitleCell(title)],
        [],
        [xlsxHeaderCell('Показатель'), xlsxHeaderCell('Значение'), xlsxHeaderCell('Единица')],
        [
          xlsxTextCell(title),
          isDuration ? xlsxDurationCell(data.value) : xlsxNumberCell(data.value),
          xlsxTextCell(isDuration ? 'ч:мм' : (data.unit ?? '')),
        ],
      ],
      columns: [{ width: 36 }, { width: 18 }, { width: 14 }],
      filterRange: null,
    };
  }

  return null;
}
