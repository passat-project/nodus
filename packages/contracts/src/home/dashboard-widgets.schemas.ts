import { z } from 'zod';

import {
  biBuilderQuerySchema,
  dashboardCustomRangeSchema,
  dashboardGlobalFilterConfigSchema,
} from './dashboard-builder.schemas.js';

/**
 * Базовые словари, геометрия и схемы виджетов BI-дашбордов и отчётов
 * (#1201, #1466, эпик #40, ADR-0058). Выделены из `dashboard.schemas.ts` по I5.
 */

/** Область применения документа дашборда. */
export const dashboardScopeSchema = z.enum(['home', 'project', 'report']);
export type DashboardScope = z.infer<typeof dashboardScopeSchema>;

/** Глобальный период BI-аналитики (пресеты + произвольный диапазон `custom`). */
export const dashboardPeriodSchema = z.enum([
  '7d',
  '30d',
  'this_month',
  'prev_month',
  '90d',
  '365d',
  'all',
  'custom',
]);
export type DashboardPeriod = z.infer<typeof dashboardPeriodSchema>;

/** Период конкретного виджета: наследовать глобальный или переопределить. */
export const widgetPeriodSchema = z.enum([
  'inherit',
  '7d',
  '30d',
  'this_month',
  'prev_month',
  '90d',
  '365d',
  'all',
]);
export type WidgetPeriod = z.infer<typeof widgetPeriodSchema>;

/** Домен-источник данных в кросс-модульном реестре BI-провайдеров (11 доменов). */
export const dashboardSourceKindSchema = z.enum([
  'tasks',
  'projects',
  'correspondence',
  'directory',
  'absences',
  'chat',
  'registries',
  'workflows',
  'crm',
  'files',
  'kb',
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

/** Вид визуализации для BI-графиков Apache ECharts (15 типов). */
export const chartTypeSchema = z.enum([
  'bar',
  'grouped_bar',
  'stacked_bar',
  'stacked_100_bar',
  'horizontal_bar',
  'line',
  'area',
  'combo',
  'donut',
  'pie',
  'gauge',
  'funnel',
  'heatmap',
  'treemap',
  'scatter',
]);
export type ChartType = z.infer<typeof chartTypeSchema>;

/** Закрытый каталог семантических готовых BI-метрик (32 базовые + 12 новых = 44). */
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
  'labor_plan_vs_fact',
  'tasks_plan_hours_total',
  'department_load_vs_norm',
  // Проекты и папки
  'projects_total',
  'projects_active',
  'projects_completed',
  'projects_by_status',
  'projects_by_type',
  'projects_by_portfolio',
  'projects_top_tasks',
  'projects_top_hours',
  'folders_issued_ratio',
  // Корреспонденция
  'letters_incoming',
  'letters_outgoing',
  'letters_new_queue',
  'letters_overdue',
  'letters_by_direction',
  'letters_by_stage',
  'letters_trend',
  'letters_assignments_completion',
  'letters_spent_hours',
  // Процессы и SLA
  'tasks_avg_stage_hours',
  'tasks_return_count',
  // Сотрудники и оргструктура
  'employees_active',
  'employees_remote',
  'employees_by_department',
  // Отсутствия
  'absences_today_count',
  'absences_by_type',
  // Файлы, БЗ и CRM
  'files_storage_bytes_total',
  'files_by_mime_group',
  'kb_pages_by_status',
  'crm_top_counterparties',
]);
export type DashboardMetric = z.infer<typeof dashboardMetricSchema>;

/** Иконка KPI-плитки и отчёта (безопасный закрытый словарь). */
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

/** Режим ширины полотна дашборда («Стандартная по центру» / «Во всю ширину»). */
export const dashboardWidthModeSchema = z.enum(['standard', 'full']);
export type DashboardWidthMode = z.infer<typeof dashboardWidthModeSchema>;

/** Безопасный URL для ссылок, баннеров и внешних картинок (anti-XSS). */
export const safeLinkUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) => {
      // eslint-disable-next-line no-control-regex -- защита от управляющих символов в URL
      if (/[\u0000-\u001f\u007f]/.test(value)) return false;
      if (value.startsWith('/')) {
        if (value.startsWith('//') || value.includes('\\')) return false;
        try {
          return new URL(value, 'https://portal.invalid').origin === 'https://portal.invalid';
        } catch {
          return false;
        }
      }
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

/** Пороги-светофоры для KPI 2.0. */
export const kpiThresholdsSchema = z.object({
  good: z.number(),
  warn: z.number(),
  direction: z.enum(['higher_better', 'lower_better']).default('higher_better'),
});
export type KpiThresholds = z.infer<typeof kpiThresholdsSchema>;

/** Один элемент медиа-виджета (внешняя ссылка для адвент-календаря или файл из хранилища). */
export const mediaWidgetItemSchema = z.discriminatedUnion('source', [
  z.object({
    id: z.string().min(1).max(64),
    source: z.literal('url'),
    url: safeLinkUrlSchema,
    /** Добавлять ежедневный `_d=YYYY-MM-DD` (кейс адвент-календаря). */
    cacheBustDaily: z.boolean().default(false),
    caption: z.string().trim().max(200).optional(),
    linkTo: safeLinkUrlSchema.optional(),
  }),
  z.object({
    id: z.string().min(1).max(64),
    source: z.literal('file'),
    fileId: z.uuid(),
    caption: z.string().trim().max(200).optional(),
    linkTo: safeLinkUrlSchema.optional(),
  }),
]);
export type MediaWidgetItem = z.infer<typeof mediaWidgetItemSchema>;

/** Режим источника данных BI-виджета: готовый пресет или свободный конструктор. */
export const widgetDataModeSchema = z.enum(['preset', 'builder']);
export type WidgetDataMode = z.infer<typeof widgetDataModeSchema>;

/** Общие поля любого виджета полотна. */
const baseWidgetFields = {
  id: z.string().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  subtitle: z.string().trim().max(160).optional(),
  layout: widgetLayoutSchema,
};

/** Конфигурация одного виджета на полотне (11 видов). */
export const dashboardWidgetSchema = z.discriminatedUnion('kind', [
  z.object({
    ...baseWidgetFields,
    kind: z.literal('kpi'),
    dataMode: widgetDataModeSchema.optional(),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    builderQuery: biBuilderQuerySchema.optional(),
    period: widgetPeriodSchema,
    tone: chartToneSchema,
    icon: widgetIconSchema,
    linkTo: safeLinkUrlSchema.optional(),
    targetValue: z.number().optional(),
    thresholds: kpiThresholdsSchema.optional(),
    showSparkline: z.boolean().optional(),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('chart'),
    dataMode: widgetDataModeSchema.optional(),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    builderQuery: biBuilderQuerySchema.optional(),
    chartType: chartTypeSchema,
    period: widgetPeriodSchema,
    tone: chartToneSchema,
    showLegend: z.boolean().optional(),
    showValues: z.boolean().optional(),
    cumulative: z.boolean().optional(),
    targetValue: z.number().optional(),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('leaderboard'),
    dataMode: widgetDataModeSchema.optional(),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    builderQuery: biBuilderQuerySchema.optional(),
    period: widgetPeriodSchema,
    limit: z.number().int().min(3).max(15),
    tone: chartToneSchema,
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('pivot'),
    builderQuery: biBuilderQuerySchema,
    period: widgetPeriodSchema,
    tone: chartToneSchema,
    showTotals: z.boolean().default(true),
    heatmapCells: z.boolean().default(true),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('table'),
    builderQuery: biBuilderQuerySchema,
    period: widgetPeriodSchema,
    limit: z.number().int().min(5).max(50).default(10),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('markdown'),
    body: z.string().trim().max(4000),
    variant: z.enum(['note', 'section_header']).default('note'),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('media'),
    displayMode: z.enum(['single', 'carousel', 'grid']).default('single'),
    fit: z.enum(['cover', 'contain']).default('cover'),
    autoPlaySeconds: z.number().int().min(0).max(30).default(0),
    items: z.array(mediaWidgetItemSchema).max(24).default([]),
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
    kind: z.literal('banner'),
    body: z.string().trim().max(1000),
    tone: chartToneSchema,
    actionLabel: z.string().trim().max(48).optional(),
    actionUrl: safeLinkUrlSchema.optional(),
  }),
]);
export type DashboardWidget = z.infer<typeof dashboardWidgetSchema>;
export type DashboardWidgetKind = DashboardWidget['kind'];

export { dashboardCustomRangeSchema, dashboardGlobalFilterConfigSchema };
