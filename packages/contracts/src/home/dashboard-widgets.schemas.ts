import { z } from 'zod';

import {
  biBuilderQuerySchema,
  dashboardCustomRangeSchema,
  dashboardGlobalFilterConfigSchema,
} from './dashboard-builder.schemas.js';
import {
  bannerWidgetFields,
  chartToneSchema,
  kpiThresholdsSchema,
  markdownWidgetFields,
  mediaWidgetFields,
  mediaWidgetItemSchema,
  pivotWidgetFields,
  safeLinkUrlSchema,
  tableWidgetFields,
  widgetPeriodSchema,
  type ChartTone,
  type KpiThresholds,
  type MediaWidgetItem,
  type WidgetPeriod,
} from './dashboard-widgets-extra.schemas.js';

/**
 * Базовые словари, геометрия и схемы виджетов BI-дашбордов и отчётов
 * (#1201, #1466, эпик #40, ADR-0058). Выделены из `dashboard.schemas.ts` по I5.
 */

/** Область применения документа дашборда. */
export const dashboardScopeSchema = z.enum(['home', 'project', 'report']);
export type DashboardScope = z.infer<typeof dashboardScopeSchema>;

/** Глобальный период BI-аналитики (пресеты + произвольный диапазон `custom`). */
export const dashboardPeriodSchema = z.enum([
  'today',
  'yesterday',
  'this_week',
  'prev_week',
  '7d',
  '30d',
  'this_month',
  'prev_month',
  '90d',
  'this_year',
  'prev_year',
  '365d',
  'all',
  'custom',
]);
export type DashboardPeriod = z.infer<typeof dashboardPeriodSchema>;

/** Домен-источник данных в кросс-модульном реестре BI-провайдеров. */
export const dashboardSourceKindSchema = z.enum([
  'tasks',
  'projects',
  'correspondence',
  'directory',
  'absences',
  'calendar',
  'chat',
  'registries',
  'workflows',
  'crm',
  'files',
  'kb',
]);
export type DashboardSourceKind = z.infer<typeof dashboardSourceKindSchema>;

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

/** Геометрия виджета на 12-колоночной адаптивной сетке. */
export const widgetLayoutSchema = z.object({
  x: z.number().int().min(0).max(11),
  y: z.number().int().min(0).max(200),
  w: z.number().int().min(2).max(12),
  h: z.number().int().min(2).max(20),
});
export type WidgetLayout = z.infer<typeof widgetLayoutSchema>;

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
  z.object({ ...baseWidgetFields, ...pivotWidgetFields }),
  z.object({ ...baseWidgetFields, ...tableWidgetFields }),
  z.object({ ...baseWidgetFields, ...markdownWidgetFields }),
  z.object({ ...baseWidgetFields, ...mediaWidgetFields }),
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
    kind: z.literal('calendar_today'),
    showResourceBookings: z.boolean().optional(),
  }),
  z.object({
    ...baseWidgetFields,
    kind: z.literal('birthdays'),
    daysAhead: z.number().int().min(7).max(31),
    limit: z.number().int().min(3).max(20),
  }),
  z.object({ ...baseWidgetFields, ...bannerWidgetFields }),
]);
export type DashboardWidget = z.infer<typeof dashboardWidgetSchema>;
export type DashboardWidgetKind = DashboardWidget['kind'];

export {
  chartToneSchema,
  dashboardCustomRangeSchema,
  dashboardGlobalFilterConfigSchema,
  kpiThresholdsSchema,
  mediaWidgetItemSchema,
  safeLinkUrlSchema,
  widgetPeriodSchema,
  type ChartTone,
  type KpiThresholds,
  type MediaWidgetItem,
  type WidgetPeriod,
};
