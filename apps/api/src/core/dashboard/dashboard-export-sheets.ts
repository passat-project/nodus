import type { Cell, Row, SheetData } from 'write-excel-file/node';
import type {
  DashboardCrossFilters,
  DashboardCustomRange,
  DashboardPeriod,
  DashboardScopeContext,
  DashboardWidget,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import {
  columnLetter,
  xlsxHeaderCell,
  xlsxNumberCell,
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

/** Человекочитаемое название типа виджета для листа «Сводка». */
export function widgetKindLabel(kind: DashboardWidget['kind']): string {
  switch (kind) {
    case 'kpi':
      return 'Показатель';
    case 'chart':
      return 'График';
    case 'leaderboard':
      return 'Рейтинг';
    case 'pivot':
      return 'Сводная таблица';
    case 'table':
      return 'Таблица';
    case 'media':
      return 'Медиа';
    case 'news_feed':
      return 'Новости';
    case 'absences_today':
      return 'Отсутствия';
    case 'birthdays':
      return 'Дни рождения';
    case 'calendar_today':
      return 'Сегодня в календаре';
    case 'banner':
      return 'Баннер';
    case 'markdown':
      return 'Текст';
  }
}

/** Человекочитаемый статус расчёта виджета для листа «Сводка». */
export function exportStatusLabel(status: WidgetQueryResult['status']): string {
  switch (status) {
    case 'ok':
      return 'Данные готовы';
    case 'empty':
      return 'Нет данных';
    case 'no_access':
      return 'Нет доступа';
    case 'module_disabled':
      return 'Модуль выключен';
    case 'channel_unavailable':
      return 'Канал недоступен';
    case 'timeout':
      return 'Превышено время расчёта';
  }
}

/** Краткое итоговое значение результата виджета для листа «Сводка». */
export function summarizeExportResult(res: WidgetQueryResult): string {
  if (res.status !== 'ok' || !res.data) return '—';
  const d = res.data;
  switch (d.kind) {
    case 'kpi':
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

/** Строит данные листа Excel для конкретного ответа виджета. */
export function buildWidgetSheet(
  title: string,
  data: NonNullable<WidgetQueryResult['data']>,
): { rows: SheetData; columns: { width: number }[]; filterRange: string | null } | null {
  if (data.kind === 'chart') {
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
          ...data.series!.map((s) => xlsxTableNumberCell(s.values[idx] ?? 0)),
        ]),
      ];
      const lastCol = columnLetter(header.length);
      return {
        rows,
        columns: [{ width: 32 }, ...data.series.map(() => ({ width: 16 }))],
        filterRange: `A3:${lastCol}${3 + data.categories.length}`,
      };
    }
    const rows: Row[] = [
      [xlsxTitleCell(title)],
      [],
      [
        xlsxHeaderCell('Категория'),
        xlsxHeaderCell(data.unit ? `Значение (${data.unit})` : 'Значение'),
      ],
      ...data.points.map((p) => [xlsxTableTextCell(p.label), xlsxTableNumberCell(p.value)]),
    ];
    return {
      rows,
      columns: [{ width: 36 }, { width: 18 }],
      filterRange: data.points.length > 0 ? `A3:B${3 + data.points.length}` : null,
    };
  }

  if (data.kind === 'leaderboard') {
    const rows: Row[] = [
      [xlsxTitleCell(title)],
      [],
      [
        xlsxHeaderCell('Участник / Элемент'),
        xlsxHeaderCell(data.unit ? `Значение (${data.unit})` : 'Значение'),
      ],
      ...data.rows.map((item) => [xlsxTableTextCell(item.label), xlsxTableNumberCell(item.value)]),
    ];
    return {
      rows,
      columns: [{ width: 36 }, { width: 18 }],
      filterRange: data.rows.length > 0 ? `A3:B${3 + data.rows.length}` : null,
    };
  }

  if (data.kind === 'pivot') {
    const header: Cell[] = [
      xlsxHeaderCell('Разрез'),
      ...data.colLabels.map((c) => xlsxHeaderCell(c)),
      xlsxHeaderCell('Итого'),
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
            return v === null || v === undefined ? xlsxTableTextCell('—') : xlsxTableNumberCell(v);
          }),
          xlsxNumberCell(total),
        ];
      }),
    ];
    const lastCol = columnLetter(header.length);
    return {
      rows,
      columns: [{ width: 30 }, ...data.colLabels.map(() => ({ width: 14 })), { width: 16 }],
      filterRange: data.rowLabels.length > 0 ? `A3:${lastCol}${3 + data.rowLabels.length}` : null,
    };
  }

  if (data.kind === 'table') {
    const header = data.columns.map((c) => xlsxHeaderCell(c.label));
    const rows: Row[] = [
      [xlsxTitleCell(title)],
      [],
      header,
      ...data.rows.map((row) =>
        data.columns.map((col) => {
          const val = row.cells[col.key];
          if (typeof val === 'number') return xlsxTableNumberCell(val);
          return xlsxTableTextCell(val === null || val === undefined ? '—' : String(val));
        }),
      ),
    ];
    const lastCol = columnLetter(Math.max(1, header.length));
    return {
      rows,
      columns: data.columns.map(() => ({ width: 24 })),
      filterRange: data.rows.length > 0 ? `A3:${lastCol}${3 + data.rows.length}` : null,
    };
  }

  if (data.kind === 'kpi') {
    return {
      rows: [
        [xlsxTitleCell(title)],
        [],
        [xlsxHeaderCell('Показатель'), xlsxHeaderCell('Значение'), xlsxHeaderCell('Единица')],
        [xlsxTextCell(title), xlsxNumberCell(data.value), xlsxTextCell(data.unit ?? '')],
      ],
      columns: [{ width: 36 }, { width: 18 }, { width: 14 }],
      filterRange: null,
    };
  }

  return null;
}
