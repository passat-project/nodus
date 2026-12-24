import { Readable } from 'node:stream';
import { Injectable } from '@nestjs/common';
import writeXlsxFile, { type Row, type Sheet } from 'write-excel-file/node';
import {
  ErrorCode,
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

import { DomainException } from '../errors/domain-exception.js';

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
/** Максимум одновременных `.xlsx`-выгрузок на инстанс API (защита пула соединений БД). */
const MAX_CONCURRENT_EXPORTS = 3;
/** Скользящее окно per-user лимита выгрузок `.xlsx` (≤ 8 запросов в минуту на пользователя). */
const USER_EXPORT_WINDOW_MS = 60_000;
const USER_EXPORT_MAX_PER_WINDOW = 8;
const USER_EXPORT_TRACKER_MAX_KEYS = 2_000;

/** Ожидает промис с жёстким таймаутом `ms`, возвращая `fallback` без утечки таймера. */
async function withDeadline<T>(promise: Promise<T>, remainingMs: number, fallback: T): Promise<T> {
  if (remainingMs <= 0) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), remainingMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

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
  private activeExports = 0;
  /** Пользователи с уже выполняемой выгрузкой (не более 1 одновременно на сотрудника). */
  private readonly activeUsers = new Set<string>();
  private readonly userWindows = new Map<string, number[]>();

  constructor(private readonly engine: DashboardQueryEngineService) {}

  /** Формирует бинарный `.xlsx` буфер (совместимость со скачиванием и тестами). */
  async buildWorkbook(params: ExportDashboardXlsxParams): Promise<Buffer> {
    return this.runGuarded(params.actor.id, async () => {
      const { sheets, filterRanges } = await this.prepareSheets(params);
      return writeXlsxFile(sheets, {
        fontFamily: 'Segoe UI',
        fontSize: 11,
        features: filterRanges.some(Boolean) ? [autoFilterFeature(filterRanges)] : [],
      }).toBuffer();
    });
  }

  /** Формирует потоковый `Readable` книги `.xlsx` (семафор держится строго на время SQL-запросов и сборки ZIP). */
  async buildWorkbookStream(params: ExportDashboardXlsxParams): Promise<Readable> {
    return this.runGuarded(params.actor.id, async () => {
      const { sheets, filterRanges } = await this.prepareSheets(params);
      const writer = writeXlsxFile(sheets, {
        fontFamily: 'Segoe UI',
        fontSize: 11,
        features: filterRanges.some(Boolean) ? [autoFilterFeature(filterRanges)] : [],
      });
      // В типах `write-excel-file/node` `toStream` описан union-типом; без аргументов возвращает `Promise<Readable>`.
      return (writer.toStream as () => Promise<Readable>)();
    });
  }

  /** Проверяет процессный и per-user семафор ДО списания минутного rate-limit (чтобы ретраи 429 не сжигали квоту). */
  private async runGuarded<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    if (this.activeUsers.has(userId) || this.activeExports >= MAX_CONCURRENT_EXPORTS) {
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Слишком много одновременных выгрузок Excel, повторите через несколько секунд',
        undefined,
        429,
      );
    }
    this.assertUserRateLimit(userId);
    this.activeExports += 1;
    this.activeUsers.add(userId);
    try {
      return await fn();
    } finally {
      this.activeExports = Math.max(0, this.activeExports - 1);
      this.activeUsers.delete(userId);
    }
  }

  /** Ограничивает частоту выгрузок `.xlsx` одного пользователя в окне 1 минуты. */
  private assertUserRateLimit(userId: string): void {
    const now = Date.now();
    const cutoff = now - USER_EXPORT_WINDOW_MS;
    const prev = (this.userWindows.get(userId) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= USER_EXPORT_MAX_PER_WINDOW) {
      this.userWindows.set(userId, prev);
      throw new DomainException(
        ErrorCode.RATE_LIMITED,
        'Превышен лимит выгрузок Excel в минуту, повторите чуть позже',
        undefined,
        429,
      );
    }
    prev.push(now);
    if (!this.userWindows.has(userId) && this.userWindows.size >= USER_EXPORT_TRACKER_MAX_KEYS) {
      const oldest = this.userWindows.keys().next().value;
      if (oldest !== undefined) this.userWindows.delete(oldest);
    }
    this.userWindows.set(userId, prev);
  }

  /** Вычисляет данные виджетов с общим дедлайном 25 с и строит структуру листов книги. */
  private async prepareSheets(
    params: ExportDashboardXlsxParams,
  ): Promise<{ sheets: Array<Sheet<Buffer>>; filterRanges: Array<AutoFilterRange | null> }> {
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

    // Ограниченный батч concurrency=4 с общим бюджетом 25с и отсечкой по оставшемуся дедлайну.
    const deadline = Date.now() + EXPORT_BUDGET_MS;
    const results = new Map<string, WidgetQueryResult>();
    const timeoutFallback = (): WidgetQueryResult => ({
      status: 'timeout',
      generatedAt: new Date().toISOString(),
      data: null,
    });
    for (let i = 0; i < queryable.length; i += EXPORT_CONCURRENCY) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const chunk = queryable.slice(i, i + EXPORT_CONCURRENCY);
      const settled = await Promise.all(
        chunk.map(async ({ widget, query }) => {
          const req = this.engine
            .queryWidget(query, params.actor, { bypassCache: true })
            .catch(timeoutFallback);
          const res = await withDeadline(req, deadline - Date.now(), timeoutFallback());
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

    return { sheets, filterRanges };
  }
}
