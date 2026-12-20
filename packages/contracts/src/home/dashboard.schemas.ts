import { z } from 'zod';

import {
  dashboardCustomRangeSchema,
  dashboardGlobalFilterConfigSchema,
} from './dashboard-builder.schemas.js';
import {
  dashboardPeriodSchema,
  dashboardScopeSchema,
  dashboardWidgetSchema,
  dashboardWidthModeSchema,
  type DashboardWidget,
} from './dashboard-widgets.schemas.js';

export * from './dashboard-widgets.schemas.js';

/**
 * Версионированные документы дашбордов (v1 и v2 с массивом `pages[]` под
 * будущие многостраничные отчёты Power BI, #1201, #1466, Дополнение ADR-0058).
 */

/** Одна страница-лист документа v2. */
export const dashboardPageSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  widgets: z.array(dashboardWidgetSchema).max(40),
});
export type DashboardPage = z.infer<typeof dashboardPageSchema>;

/** Устаревший документ v1 (обратная совместимость чтения старой Главной). */
export const dashboardDocumentV1Schema = z.object({
  schemaVersion: z.literal(1),
  defaults: z.object({
    period: dashboardPeriodSchema,
  }),
  widgets: z.array(dashboardWidgetSchema).max(40),
});
export type DashboardDocumentV1 = z.infer<typeof dashboardDocumentV1Schema>;

/** Актуальный документ v2: настройки ширины, глобальные фильтры и `pages[]`. */
export const dashboardDocumentV2Schema = z.object({
  schemaVersion: z.literal(2),
  layoutSettings: z
    .object({
      widthMode: dashboardWidthModeSchema.default('standard'),
    })
    .default({ widthMode: 'standard' }),
  defaults: z.object({
    period: dashboardPeriodSchema,
    customRange: dashboardCustomRangeSchema.optional(),
  }),
  globalFilters: z.array(dashboardGlobalFilterConfigSchema).max(8).default([]),
  pages: z.array(dashboardPageSchema).min(1).max(10),
});
export type DashboardDocumentV2 = z.infer<typeof dashboardDocumentV2Schema>;

/** Объединённая схема чтения (принимает v1 и v2). */
export const dashboardDocumentSchema = z.union([
  dashboardDocumentV2Schema,
  dashboardDocumentV1Schema,
]);
export type DashboardDocument = z.infer<typeof dashboardDocumentSchema>;

/**
 * Переписывает устаревшие внутренние маршруты виджетов, сохранённых в БД до
 * переезда разделов (#1680: `/employees` → `/company`, с сохранением query/hash).
 */
function migrateLegacyWidgetLink(linkTo: string): string {
  if (linkTo === '/employees' || linkTo === '/employees/') return '/company';
  if (linkTo.startsWith('/employees?') || linkTo.startsWith('/employees#')) {
    return `/company${linkTo.slice('/employees'.length)}`;
  }
  if (linkTo.startsWith('/employees/?') || linkTo.startsWith('/employees/#')) {
    return `/company${linkTo.slice('/employees/'.length)}`;
  }
  return linkTo;
}

/** Применяет миграцию устаревших ссылок ко всем виджетам страницы без мутации входа. */
function migratePageWidgets(widgets: DashboardWidget[]): DashboardWidget[] {
  let changed = false;
  const next = widgets.map((widget) => {
    if (!('linkTo' in widget) || typeof widget.linkTo !== 'string') return widget;
    const migrated = migrateLegacyWidgetLink(widget.linkTo);
    if (migrated === widget.linkTo) return widget;
    changed = true;
    return { ...widget, linkTo: migrated };
  });
  return changed ? next : widgets;
}

/**
 * Прозрачно приводит документ v1 или v2 к каноническому `DashboardDocumentV2`
 * без потери данных и без destructive-миграций БД (C5), а также переписывает
 * устаревшие ссылки разделов (#1680).
 */
export function normalizeDashboardDocument(doc: DashboardDocument): DashboardDocumentV2 {
  if (doc.schemaVersion === 2) {
    const pages =
      doc.pages.length > 0 ? doc.pages : [{ id: 'main', title: 'Основная', widgets: [] }];
    return {
      schemaVersion: 2,
      layoutSettings: { widthMode: doc.layoutSettings?.widthMode ?? 'standard' },
      defaults: {
        period: doc.defaults.period,
        ...(doc.defaults.customRange ? { customRange: doc.defaults.customRange } : {}),
      },
      globalFilters: doc.globalFilters ?? [],
      pages: pages.map((page) => ({ ...page, widgets: migratePageWidgets(page.widgets) })),
    };
  }
  return {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'standard' },
    defaults: { period: doc.defaults.period },
    globalFilters: [],
    pages: [{ id: 'main', title: 'Основная', widgets: migratePageWidgets(doc.widgets) }],
  };
}

/** Возвращает массив виджетов первой (активной) страницы для v1 и v2. */
export function getDashboardWidgets(doc: DashboardDocument): DashboardWidget[] {
  if (doc.schemaVersion === 2) {
    return doc.pages[0]?.widgets ?? [];
  }
  return doc.widgets;
}

/** Возвращает новый v2-документ с обновлённым списком виджетов первой страницы. */
export function withDashboardWidgets(
  doc: DashboardDocument,
  widgets: DashboardWidget[],
): DashboardDocumentV2 {
  const v2 = normalizeDashboardDocument(doc);
  const first = v2.pages[0] ?? { id: 'main', title: 'Основная', widgets: [] };
  return {
    ...v2,
    pages: [{ ...first, widgets }, ...v2.pages.slice(1)],
  };
}

/** Ответ `GET/PUT/POST /home/dashboard`. */
export const dashboardResponseSchema = z.object({
  scope: dashboardScopeSchema,
  scopeId: z.string().min(1).max(64),
  revision: z.number().int().min(0),
  isDefault: z.boolean(),
  updatedAt: z.string().nullable(),
  document: dashboardDocumentSchema,
  /** Карта подписанных URL (`fileId → /api/v1/files/:id/content?exp=...&sig=...`) для медиа-виджетов. */
  mediaUrls: z.record(z.string(), z.string()).optional(),
});
export type DashboardResponse = z.infer<typeof dashboardResponseSchema>;

/** Тело `PUT /home/dashboard` и `PUT /reports/:id/document` с оптимистичной ревизией. */
export const saveDashboardBodySchema = z.object({
  expectedRevision: z.number().int().min(0).max(2_147_483_647),
  document: dashboardDocumentSchema,
});
export type SaveDashboardBody = z.infer<typeof saveDashboardBodySchema>;
