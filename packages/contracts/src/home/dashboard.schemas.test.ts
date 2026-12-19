import { describe, expect, it } from 'vitest';

import {
  dashboardDocumentSchema,
  dashboardWidgetSchema,
  getDashboardWidgets,
  normalizeDashboardDocument,
  safeLinkUrlSchema,
  saveDashboardBodySchema,
} from './dashboard.schemas.js';
import { widgetQueryBodySchema } from './dashboard-query.schemas.js';
import { DASHBOARD_METRIC_CATALOG, defaultHomeDashboardDocument } from './default-dashboard.js';
import { SYSTEM_REPORT_TEMPLATES } from '../reports/default-report-templates.js';
import { createReportBodySchema, updateReportSharesBodySchema } from '../reports/report.schemas.js';

/**
 * Юнит-тесты контрактов корпоративного дашборда Главной (#1201):
 * валидация пресета по умолчанию, защита URL от XSS (javascript:/data:)
 * и полнота каталога метрик.
 */
describe('dashboard.schemas (#1201)', () => {
  it('системный пресет defaultHomeDashboardDocument проходит строгую zod-валидацию v2', () => {
    const doc = defaultHomeDashboardDocument();
    const parsed = dashboardDocumentSchema.parse(doc);
    expect(parsed.schemaVersion).toBe(2);
    const widgets = getDashboardWidgets(parsed);
    expect(widgets.length).toBeGreaterThanOrEqual(8);
    const ids = widgets.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('normalizeDashboardDocument прозрачно переводит старый v1 документ в v2', () => {
    const v1 = dashboardDocumentSchema.parse({
      schemaVersion: 1,
      defaults: { period: '30d' },
      widgets: [
        {
          id: 'w1',
          kind: 'banner',
          title: 'Объявление',
          body: 'Привет',
          tone: 'chart-1',
          layout: { x: 0, y: 0, w: 6, h: 2 },
        },
      ],
    });
    const v2 = normalizeDashboardDocument(v1);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.layoutSettings.widthMode).toBe('standard');
    expect(v2.pages).toHaveLength(1);
    expect(v2.pages[0]?.widgets).toHaveLength(1);
  });

  it('normalizeDashboardDocument мигрирует устаревшую ссылку /employees → /company (#1680)', () => {
    const v2Doc = dashboardDocumentSchema.parse({
      schemaVersion: 2,
      defaults: { period: '30d' },
      pages: [
        {
          id: 'main',
          title: 'Основная',
          widgets: [
            {
              id: 'kpi-employees',
              kind: 'kpi',
              title: 'Сотрудников в штате',
              source: 'directory',
              metric: 'employees_active',
              period: 'inherit',
              icon: 'users',
              tone: 'chart-2',
              linkTo: '/employees',
              layout: { x: 0, y: 0, w: 3, h: 2 },
            },
            {
              id: 'kpi-dept',
              kind: 'kpi',
              title: 'Отдел',
              source: 'directory',
              metric: 'employees_active',
              period: 'inherit',
              icon: 'users',
              tone: 'chart-2',
              linkTo: '/employees/?view=structure',
              layout: { x: 3, y: 0, w: 3, h: 2 },
            },
            {
              id: 'kpi-other',
              kind: 'kpi',
              title: 'Другой раздел',
              source: 'tasks',
              metric: 'tasks_active',
              period: 'inherit',
              icon: 'tasks',
              tone: 'chart-1',
              linkTo: '/employees#top',
              layout: { x: 6, y: 0, w: 3, h: 2 },
            },
            {
              id: 'kpi-extra',
              kind: 'kpi',
              title: 'Смежный путь',
              source: 'tasks',
              metric: 'tasks_active',
              period: 'inherit',
              icon: 'tasks',
              tone: 'chart-1',
              linkTo: '/employees-extra',
              layout: { x: 9, y: 0, w: 3, h: 2 },
            },
          ],
        },
      ],
    });
    const normalized = normalizeDashboardDocument(v2Doc);
    const widgets = getDashboardWidgets(normalized);
    expect(widgets[0]).toMatchObject({ id: 'kpi-employees', linkTo: '/company' });
    expect(widgets[1]).toMatchObject({ id: 'kpi-dept', linkTo: '/company?view=structure' });
    expect(widgets[2]).toMatchObject({ id: 'kpi-other', linkTo: '/company#top' });
    expect(widgets[3]).toMatchObject({ id: 'kpi-extra', linkTo: '/employees-extra' });
  });

  it('валидирует медиа-виджет (адвент-календарь URL и файл) и все 4 системных шаблона', () => {
    const mediaOk = dashboardWidgetSchema.safeParse({
      id: 'media-advent',
      kind: 'media',
      title: 'Адвент-календарь',
      layout: { x: 0, y: 0, w: 6, h: 6 },
      displayMode: 'single',
      fit: 'contain',
      autoPlaySeconds: 0,
      items: [
        {
          id: 'img-1',
          source: 'url',
          url: 'https://advent.example.com/today.png',
          cacheBustDaily: true,
          caption: 'День 12',
        },
      ],
    });
    expect(mediaOk.success).toBe(true);

    const mediaBadUrl = dashboardWidgetSchema.safeParse({
      id: 'media-xss',
      kind: 'media',
      title: 'XSS',
      layout: { x: 0, y: 0, w: 6, h: 6 },
      items: [{ id: 'x', source: 'url', url: 'javascript:alert(1)', cacheBustDaily: false }],
    });
    expect(mediaBadUrl.success).toBe(false);

    for (const tpl of SYSTEM_REPORT_TEMPLATES) {
      const parsed = dashboardDocumentSchema.parse(tpl.document());
      expect(parsed.schemaVersion).toBe(2);
      expect(getDashboardWidgets(parsed).length).toBeGreaterThanOrEqual(4);
    }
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

    // customFilters ограничен 16 ключами (защита от раздувания payload/SQL).
    const okCustom = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, 'v']));
    const tooManyCustom = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 'v']));
    expect(
      widgetQueryBodySchema.safeParse({
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_active',
        period: '30d',
        filters: { customFilters: okCustom },
      }).success,
    ).toBe(true);
    expect(
      widgetQueryBodySchema.safeParse({
        kind: 'kpi',
        source: 'tasks',
        metric: 'tasks_active',
        period: '30d',
        filters: { customFilters: tooManyCustom },
      }).success,
    ).toBe(false);
  });

  it('DASHBOARD_METRIC_CATALOG не содержит дубликатов метрик', () => {
    const metrics = DASHBOARD_METRIC_CATALOG.map((m) => m.metric);
    expect(new Set(metrics).size).toBe(metrics.length);
  });

  it('createReportBodySchema и updateReportSharesBodySchema валидируют связки section/projectId и subjectKind/subjectId', () => {
    const projId = '00000000-0000-4000-8000-00000000a010';
    expect(
      createReportBodySchema.safeParse({ section: 'project', scopeKind: 'project', title: 'X' })
        .success,
    ).toBe(false);
    expect(
      createReportBodySchema.safeParse({
        section: 'project',
        scopeKind: 'company',
        projectId: projId,
        title: 'X',
      }).success,
    ).toBe(false);
    expect(
      createReportBodySchema.safeParse({
        section: 'shared',
        scopeKind: 'company',
        projectId: projId,
        title: 'X',
      }).success,
    ).toBe(false);
    expect(
      createReportBodySchema.safeParse({
        section: 'project',
        scopeKind: 'project',
        projectId: projId,
        title: 'Отчёт объекта',
      }).success,
    ).toBe(true);

    expect(
      updateReportSharesBodySchema.safeParse({
        rules: [{ subjectKind: 'all', subjectId: projId, level: 'view' }],
      }).success,
    ).toBe(false);
    expect(
      updateReportSharesBodySchema.safeParse({
        rules: [{ subjectKind: 'user', subjectId: null, level: 'view' }],
      }).success,
    ).toBe(false);
    expect(
      updateReportSharesBodySchema.safeParse({
        rules: [
          { subjectKind: 'all', subjectId: null, level: 'view' },
          { subjectKind: 'user', subjectId: projId, level: 'edit' },
        ],
      }).success,
    ).toBe(true);
  });
});
