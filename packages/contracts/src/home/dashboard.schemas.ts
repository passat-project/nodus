import { z } from 'zod';

/**
 * Контракты корпоративного сайта-дашборда и BI-конструктора виджетов (#1201,
 * эпик #40, ADR-0058). Движок универсален по `(scope, scopeId)`: сейчас
 * используется для Главной (`home/default`), далее переиспользуется для
 * вкладки «Отчёт» проекта (`project/<projectId>`) и раздела «Отчёты».
 */

/** Область применения документа дашборда. */
export const dashboardScopeSchema = z.enum(['home', 'project', 'report']);
export type DashboardScope = z.infer<typeof dashboardScopeSchema>;

/** Глобальный период BI-аналитики. */
export const dashboardPeriodSchema = z.enum(['7d', '30d', '90d', '365d', 'all']);
export type DashboardPeriod = z.infer<typeof dashboardPeriodSchema>;

/** Период конкретного виджета: наследовать глобальный или переопределить. */
export const widgetPeriodSchema = z.enum(['inherit', '7d', '30d', '90d', '365d', 'all']);
export type WidgetPeriod = z.infer<typeof widgetPeriodSchema>;

/** Домен-источник данных в кросс-модульном реестре BI-провайдеров. */
export const dashboardSourceKindSchema = z.enum([
  'tasks',
  'projects',
  'correspondence',
  'directory',
  'absences',
  'chat',
]);
export type DashboardSourceKind = z.infer<typeof dashboardSourceKindSchema>;

/** Цветовой слот из colorblind-safe палитры `--chart-1..6`. */
export const chartToneSchema = z.enum([
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
]);
export type ChartTone = z.infer<typeof chartToneSchema>;

/** Вид визуализации для BI-графиков Recharts. */
export const chartTypeSchema = z.enum(['bar', 'horizontal_bar', 'line', 'area', 'donut']);
export type ChartType = z.infer<typeof chartTypeSchema>;

/** Закрытый каталог семантических BI-метрик, доступных виджетам. */
export const dashboardMetricSchema = z.enum([
  // Задачи и трудозатраты
  'tasks_total',
  'tasks_active',
  'tasks_overdue',
  'tasks_completed',
  'tasks_by_status',
  'tasks_by_priority',
  'tasks_by_type',
  'tasks_completed_trend',
  'labor_hours_total',
  'labor_hours_trend',
  'labor_by_user',
  'overtime_by_user',
  // Проекты
  'projects_total',
  'projects_active',
  'projects_completed',
  'projects_by_status',
  'projects_by_type',
  'projects_by_portfolio',
  'projects_top_tasks',
  'projects_top_hours',
  // Корреспонденция
  'letters_incoming',
  'letters_outgoing',
  'letters_new_queue',
  'letters_overdue',
  'letters_by_direction',
  'letters_by_stage',
  'letters_trend',
  // Сотрудники и оргструктура
  'employees_active',
  'employees_remote',
  'employees_by_department',
  // Отсутствия
  'absences_today_count',
  'absences_by_type',
]);
export type DashboardMetric = z.infer<typeof dashboardMetricSchema>;

/** Иконка быстрой ссылки или KPI-плитки (безопасный закрытый словарь). */
export const widgetIconSchema = z.enum([
  'users',
  'folder',
  'tasks',
  'mail',
  'clock',
  'flame',
  'chart',
  'file',
  'link',
  'calendar',
  'building',
  'sparkles',
  'shield',
  'book',
]);
export type WidgetIcon = z.infer<typeof widgetIconSchema>;

/**
 * Безопасный URL для быстрых ссылок и баннеров (anti-XSS): допускаются только
 * внутренние относительные пути портала (`/tasks`, `/projects`) или `http(s)://`.
 * Протоколы `javascript:`, `data:`, `vbscript:` и protocol-relative `//` режутся.
 */
export const safeLinkUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) => {
      if (value.startsWith('/') && !value.startsWith('//')) return true;
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Допустимы только внутренние пути (/...) или ссылки http(s)://' },
  );

/** Геометрия виджета на 12-колоночной адаптивной сетке. */
export const widgetLayoutSchema = z.object({
  x: z.number().int().min(0).max(11),
  y: z.number().int().min(0).max(200),
  w: z.number().int().min(2).max(12),
  h: z.number().int().min(2).max(20),
});
export type WidgetLayout = z.infer<typeof widgetLayoutSchema>;

/** Общие поля любого виджета полотна. */
const baseWidgetFields = {
  id: z.string().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  subtitle: z.string().trim().max(160).optional(),
  layout: widgetLayoutSchema,
};

/** Быстрая ссылка внутри плитки ссылок/регламентов. */
export const quickLinkItemSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(60),
  description: z.string().trim().max(120).optional(),
  url: safeLinkUrlSchema,
  icon: widgetIconSchema,
});
export type QuickLinkItem = z.infer<typeof quickLinkItemSchema>;

/** Конфигурация одного виджета на полотне (дискриминированный union по `kind`). */
export const dashboardWidgetSchema = z.discriminatedUnion('kind', [
  z.object({
    ...baseWidgetFields,
    kind: z.literal('kpi'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    period: widgetPeriodSchema,
    tone: chartToneSchema,
    icon: widgetIconSchema,
    linkTo: safeLinkUrlSchema.optional(),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('chart'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    chartType: chartTypeSchema,
    period: widgetPeriodSchema,
    tone: chartToneSchema,
    showLegend: z.boolean().optional(),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('leaderboard'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    period: widgetPeriodSchema,
    limit: z.number().int().min(3).max(15),
    tone: chartToneSchema,
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('news_feed'),
    channelId: z.uuid().nullable(),
    limit: z.number().int().min(3).max(15),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('absences_today'),
    showUpcoming: z.boolean(),
    limit: z.number().int().min(3).max(20),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('birthdays'),
    daysAhead: z.number().int().min(7).max(31),
    limit: z.number().int().min(3).max(20),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('quick_links'),
    columns: z.number().int().min(1).max(4),
    items: z.array(quickLinkItemSchema).max(16),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('banner'),
    body: z.string().trim().max(1000),
    tone: chartToneSchema,
    actionLabel: z.string().trim().max(48).optional(),
    actionUrl: safeLinkUrlSchema.optional(),
  }),
]);
export type DashboardWidget = z.infer<typeof dashboardWidgetSchema>;
export type DashboardWidgetKind = DashboardWidget['kind'];

/** Версионированный JSON-документ раскладки и виджетов. */
export const dashboardDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  defaults: z.object({
    period: dashboardPeriodSchema,
  }),
  widgets: z.array(dashboardWidgetSchema).max(40),
});
export type DashboardDocument = z.infer<typeof dashboardDocumentSchema>;

/** Ответ `GET/PUT/POST /home/dashboard`. */
export const dashboardResponseSchema = z.object({
  scope: dashboardScopeSchema,
  scopeId: z.string().min(1).max(64),
  revision: z.number().int().min(0),
  isDefault: z.boolean(),
  updatedAt: z.string().nullable(),
  document: dashboardDocumentSchema,
});
export type DashboardResponse = z.infer<typeof dashboardResponseSchema>;

/** Тело `PUT /home/dashboard` с оптимистичной проверкой ревизии. */
export const saveDashboardBodySchema = z.object({
  expectedRevision: z.number().int().min(0),
  document: dashboardDocumentSchema,
});
export type SaveDashboardBody = z.infer<typeof saveDashboardBodySchema>;

export {
  chartPointSchema,
  dashboardAbsenceItemSchema,
  dashboardMetricMetaSchema,
  dashboardOpenChannelSchema,
  dashboardSourcesResponseSchema,
  leaderboardRowSchema,
  newsFeedItemSchema,
  widgetQueryBodySchema,
  widgetQueryPayloadSchema,
  widgetQueryResultSchema,
  widgetQueryStatusSchema,
  type ChartPoint,
  type DashboardAbsenceItem,
  type DashboardMetricMeta,
  type DashboardOpenChannel,
  type DashboardSourcesResponse,
  type LeaderboardRow,
  type NewsFeedItem,
  type WidgetQueryBody,
  type WidgetQueryPayload,
  type WidgetQueryResult,
  type WidgetQueryStatus,
} from './dashboard-query.schemas.js';
