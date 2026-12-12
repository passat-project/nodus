import { Injectable } from '@nestjs/common';
import writeXlsxFile, { type Row, type Sheet } from 'write-excel-file/node';
import {
  getDashboardWidgets,
  normalizeDashboardDocument,
  ui,
  type AuthUser,
  type DashboardCrossFilters,
  type DashboardCustomRange,
  type DashboardDocument,
  type DashboardPeriod,
  type DashboardScopeContext,
  type DashboardWidget,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import {
  autoFilterFeature,
  formatXlsxDateTime,
  safeXlsxSheetName,
  xlsxHeaderCell,
  xlsxLabelCell,
  xlsxTableTextCell,
  xlsxTitleCell,
  xlsxValueCell,
  type AutoFilterRange,
} from '../export/xlsx-format.js';
import {
  buildServerWidgetQuery,
  buildWidgetSheet,
  exportStatusLabel,
  summarizeExportResult,
  widgetKindLabel,
} from './dashboard-export-sheets.js';
import { DashboardQueryEngineService } from './dashboard-query-engine.service.js';

const EXPORT_CONCURRENCY = 4;
const EXPORT_BUDGET_MS = 25_000;

export interface ExportDashboardXlsxParams {
  title: string;
  document: DashboardDocument;
  actor: AuthUser;
  widgetId?: string;
  period?: DashboardPeriod;
  customRange?: DashboardCustomRange;
  globalFilters?: DashboardCrossFilters;
  scopeContext?: DashboardScopeContext;
}

/**
 * Серверная генерация `.xlsx` для любого дашборда Главной или отчёта (#1466, ADR-0061):
 * - пересчитывает виджеты строго от имени `actor` без кэша (I8);
 * - ограничивает параллельность (`concurrency = 4`) и общий бюджет 25 с (C2);
 * - защищает все ячейки от формульных инъекций (`excelSafeText`) и ставит автофильтр.
 */
@Injectable()
export class DashboardExportXlsxService {
  constructor(private readonly engine: DashboardQueryEngineService) {}

  /** Формирует бинарный `.xlsx` буфер отчёта или одного выбранного виджета. */
  async buildWorkbook(params: ExportDashboardXlsxParams): Promise<Buffer> {
    const doc = normalizeDashboardDocument(params.document);
    const period: DashboardPeriod = params.period ?? doc.defaults.period ?? '30d';
    const customRange =
      period === 'custom' ? (params.customRange ?? doc.defaults.customRange) : undefined;
    const allWidgets = getDashboardWidgets(doc);
    const targetWidgets = params.widgetId
      ? allWidgets.filter((w) => w.id === params.widgetId)
      : allWidgets;

    const queryable = targetWidgets
      .map((widget) => ({
        widget,
        query: buildServerWidgetQuery(
          widget,
          period,
          customRange,
          params.globalFilters,
          params.scopeContext,
        ),
      }))
      .filter(
        (entry): entry is { widget: DashboardWidget; query: WidgetQueryBody } =>
          entry.query !== null,
      );

    // Ограниченный батч concurrency=4 с общим бюджетом 25с (C2).
    const deadline = Date.now() + EXPORT_BUDGET_MS;
    const results = new Map<string, WidgetQueryResult>();
    for (let i = 0; i < queryable.length; i += EXPORT_CONCURRENCY) {
      if (Date.now() > deadline) break;
      const chunk = queryable.slice(i, i + EXPORT_CONCURRENCY);
      const settled = await Promise.all(
        chunk.map(async ({ widget, query }) => {
          const res = await this.engine
            .queryWidget(query, params.actor, { bypassCache: true })
            .catch((): WidgetQueryResult => ({
              status: 'timeout',
              generatedAt: new Date().toISOString(),
              data: null,
            }));
          return { id: widget.id, res };
        }),
      );
      for (const item of settled) results.set(item.id, item.res);
    }

    const usedNames = new Set<string>();
    const sheets: Array<Sheet<Buffer>> = [];
    const filterRanges: Array<AutoFilterRange | null> = [];

    // 1. Лист «Сводка»
    const summaryName = safeXlsxSheetName('Сводка', usedNames);
    const summaryRows: Row[] = [
      [xlsxTitleCell(params.title)],
      [],
      [xlsxLabelCell('Сформирован:'), xlsxValueCell(formatXlsxDateTime(new Date()))],
      [xlsxLabelCell('Период:'), xlsxValueCell(ui.home.dashboard.periods[period])],
      [],
      [
        xlsxHeaderCell('Виджет'),
        xlsxHeaderCell('Тип'),
        xlsxHeaderCell('Статус'),
        xlsxHeaderCell('Итоговое значение'),
      ],
    ];

    for (const { widget } of queryable) {
      const res = results.get(widget.id);
      summaryRows.push([
        xlsxTableTextCell(widget.title),
        xlsxTableTextCell(widgetKindLabel(widget.kind)),
        xlsxTableTextCell(res ? exportStatusLabel(res.status) : 'Пропущен (таймаут)'),
        xlsxTableTextCell(res ? summarizeExportResult(res) : '—'),
      ]);
    }

    sheets.push({
      sheet: summaryName,
      data: summaryRows,
      columns: [{ width: 38 }, { width: 22 }, { width: 20 }, { width: 28 }],
      stickyRowsCount: 1,
    });
    filterRanges.push(
      queryable.length > 0
        ? { sheetName: summaryName, range: `A6:D${6 + queryable.length}` }
        : null,
    );

    // 2. Отдельный лист на каждый табличный/графический виджет с данными
    for (const { widget } of queryable) {
      const res = results.get(widget.id);
      if (!res || res.status !== 'ok' || !res.data) continue;
      const built = buildWidgetSheet(widget.title, res.data);
      if (!built) continue;
      const name = safeXlsxSheetName(widget.title, usedNames);
      sheets.push({
        sheet: name,
        data: built.rows,
        columns: built.columns,
        stickyRowsCount: 1,
      });
      filterRanges.push(built.filterRange ? { sheetName: name, range: built.filterRange } : null);
    }

    return writeXlsxFile(sheets, {
      fontFamily: 'Segoe UI',
      fontSize: 11,
      features: filterRanges.some(Boolean) ? [autoFilterFeature(filterRanges)] : [],
    }).toBuffer();
  }
}
