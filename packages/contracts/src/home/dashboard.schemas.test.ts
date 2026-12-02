import { describe, expect, it } from 'vitest';

import {
  dashboardDocumentSchema,
  dashboardWidgetSchema,
  safeLinkUrlSchema,
  saveDashboardBodySchema,
} from './dashboard.schemas.js';
import { widgetQueryBodySchema } from './dashboard-query.schemas.js';
import { DASHBOARD_METRIC_CATALOG, defaultHomeDashboardDocument } from './default-dashboard.js';

/**
 * Юнит-тесты контрактов корпоративного дашборда Главной (#1201):
 * валидация пресета по умолчанию, защита URL от XSS (javascript:/data:)
 * и полнота каталога метрик.
 */
describe('dashboard.schemas (#1201)', () => {
  it('системный пресет defaultHomeDashboardDocument проходит строгую zod-валидацию', () => {
    const doc = defaultHomeDashboardDocument();
    const parsed = dashboardDocumentSchema.parse(doc);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.widgets.length).toBeGreaterThanOrEqual(8);
    const ids = parsed.widgets.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('safeLinkUrlSchema пропускает внутренние пути и http(s), режет javascript:/data:/protocol-relative', () => {
    expect(safeLinkUrlSchema.safeParse('/tasks').success).toBe(true);
    expect(safeLinkUrlSchema.safeParse('/projects?status=active').success).toBe(true);
    expect(safeLinkUrlSchema.safeParse('https://nodus.by/docs').success).toBe(true);
    expect(safeLinkUrlSchema.safeParse('http://intranet.local/wiki').success).toBe(true);

    expect(safeLinkUrlSchema.safeParse('javascript:alert(1)').success).toBe(false);
    expect(safeLinkUrlSchema.safeParse('JAVASCRIPT:alert(1)').success).toBe(false);
    expect(safeLinkUrlSchema.safeParse('data:text/html,<script>alert(1)</script>').success).toBe(
      false,
    );
    expect(safeLinkUrlSchema.safeParse('//evil.example/phish').success).toBe(false);
    expect(safeLinkUrlSchema.safeParse('/\\evil.example/phish').success).toBe(false);
    expect(safeLinkUrlSchema.safeParse('/\\/evil.example').success).toBe(false);
    expect(safeLinkUrlSchema.safeParse('/\tevil.example').success).toBe(false);
    expect(safeLinkUrlSchema.safeParse('vbscript:msgbox(1)').success).toBe(false);
  });

  it('saveDashboardBodySchema проверяет expectedRevision >= 0 и отклоняет выход виджета за 12 колонок', () => {
    const valid = saveDashboardBodySchema.safeParse({
      expectedRevision: 0,
      document: defaultHomeDashboardDocument(),
    });
    expect(valid.success).toBe(true);

    const invalidCol = dashboardWidgetSchema.safeParse({
      id: 'bad-w',
      kind: 'banner',
      title: 'Тест',
      body: 'Текст',
      tone: 'chart-1',
      layout: { x: 0, y: 0, w: 13, h: 3 },
    });
    expect(invalidCol.success).toBe(false);
  });

  it('widgetQueryBodySchema принимает корректный запрос BI-графика и отклоняет пустой', () => {
    expect(
      widgetQueryBodySchema.safeParse({
        kind: 'chart',
        source: 'tasks',
        metric: 'labor_hours_trend',
        period: '30d',
      }).success,
    ).toBe(true);

    expect(widgetQueryBodySchema.safeParse({ kind: 'unknown' }).success).toBe(false);
  });

  it('dashboardCrossFiltersSchema валидирует UUID/enum и отклоняет произвольные строки (Sec-2)', () => {
    const validUuid = '00000000-0000-4000-8000-00000000a001';
    expect(
      widgetQueryBodySchema.safeParse({
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_active',
        period: '30d',
        filters: {
          projectId: validUuid,
          taskStatus: 'active',
          taskPriority: 'high',
          departmentId: 'no-department',
          letterDirection: 'incoming',
          weekStart: '2026-11-23',
        },
      }).success,
    ).toBe(true);

    // Невалидный UUID в projectId обязан отклоняться 400 VALIDATION_FAILED (не доходить до Prisma)
    expect(
      widgetQueryBodySchema.safeParse({
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_active',
        period: '30d',
        filters: { projectId: 'not-a-uuid' },
      }).success,
    ).toBe(false);

    // Неизвестный enum в taskStatus обязан отклоняться
    expect(
      widgetQueryBodySchema.safeParse({
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_active',
        period: '30d',
        filters: { taskStatus: 'hacked' },
      }).success,
    ).toBe(false);
  });

  it('DASHBOARD_METRIC_CATALOG не содержит дубликатов метрик', () => {
    const metrics = DASHBOARD_METRIC_CATALOG.map((m) => m.metric);
    expect(new Set(metrics).size).toBe(metrics.length);
  });
});
