import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, DashboardDocumentV2, WidgetQueryResult } from '@nodus/contracts';

import { DashboardExportXlsxService } from '../../core/dashboard/dashboard-export-xlsx.service.js';
import type { DashboardQueryEngineService } from '../../core/dashboard/dashboard-query-engine.service.js';
import { excelSafeText } from '../../core/export/xlsx-format.js';

const ACTOR: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'user@nodus.local',
  displayName: 'Петров П.П.',
  permissions: [],
};

const DOC: DashboardDocumentV2 = {
  schemaVersion: 2,
  layoutSettings: { widthMode: 'standard' },
  defaults: { period: '30d' },
  globalFilters: [],
  pages: [
    {
      id: 'main',
      title: 'Основная',
      widgets: [
        {
          id: 'w-kpi',
          kind: 'kpi',
          title: "=CMD|' /C calc'!A0",
          source: 'tasks',
          metric: 'tasks_total',
          period: 'inherit',
          layout: { x: 0, y: 0, w: 3, h: 2 },
          tone: 'chart-1',
          icon: 'tasks',
          dataMode: 'preset',
        },
        {
          id: 'w-chart',
          kind: 'chart',
          title: 'Задачи по статусам',
          source: 'tasks',
          metric: 'tasks_by_status',
          chartType: 'bar',
          period: 'inherit',
          layout: { x: 3, y: 0, w: 6, h: 4 },
          tone: 'chart-2',
          dataMode: 'preset',
        },
      ],
    },
  ],
};

/** Тесты серверного Excel-экспорта отчётов (#1466, ADR-0061, SEC-13, C2). */
describe('DashboardExportXlsxService (#1466)', () => {
  it('защищает опасные формулы Excel (SEC-13) через excelSafeText', () => {
    expect(excelSafeText("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(excelSafeText('+SUM(A1:A5)')).toBe("'+SUM(A1:A5)");
    expect(excelSafeText('@HYPERLINK("http://evil")')).toBe('\'@HYPERLINK("http://evil")');
    expect(excelSafeText('Обычный заголовок')).toBe('Обычный заголовок');
  });

  it('генерирует валидный ZIP/OOXML .xlsx буфер и пересчитывает виджеты с bypassCache=true от имени actor', async () => {
    const queryWidget = vi.fn(async (q: { kind: string }): Promise<WidgetQueryResult> => {
      if (q.kind === 'kpi') {
        return {
          status: 'ok',
          generatedAt: new Date().toISOString(),
          data: { kind: 'kpi', value: 42, unit: 'задач', previousValue: 40, deltaPercent: 5 },
        };
      }
      return {
        status: 'ok',
        generatedAt: new Date().toISOString(),
        data: {
          kind: 'chart',
          points: [
            { key: 'active', label: 'В работе', value: 20 },
            { key: 'done', label: '=HYPERLINK("http://x")', value: 22 },
          ],
        },
      };
    });
    const engine = { queryWidget } as unknown as DashboardQueryEngineService;
    const svc = new DashboardExportXlsxService(engine);

    const buf = await svc.buildWorkbook({
      title: 'Тестовый отчёт',
      document: DOC,
      actor: ACTOR,
    });

    // Валидный OOXML-архив начинается с PK\x03\x04
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.byteLength).toBeGreaterThan(1000);
    expect(buf.subarray(0, 2).toString('utf8')).toBe('PK');
    expect(queryWidget).toHaveBeenCalledTimes(2);
    expect(queryWidget).toHaveBeenCalledWith(expect.anything(), ACTOR, { bypassCache: true });
  });

  it('поддерживает экспорт одного выбранного виджета по widgetId', async () => {
    const queryWidget = vi.fn(async (): Promise<WidgetQueryResult> => ({
      status: 'ok',
      generatedAt: new Date().toISOString(),
      data: { kind: 'kpi', value: 7, previousValue: null, deltaPercent: null },
    }));
    const svc = new DashboardExportXlsxService({
      queryWidget,
    } as unknown as DashboardQueryEngineService);

    const buf = await svc.buildWorkbook({
      title: 'Один виджет',
      document: DOC,
      actor: ACTOR,
      widgetId: 'w-kpi',
    });

    expect(buf.byteLength).toBeGreaterThan(500);
    expect(queryWidget).toHaveBeenCalledTimes(1);
  });
});
