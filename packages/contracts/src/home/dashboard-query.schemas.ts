import { z } from 'zod';

import { absenceTypeSchema } from '../absences/absence-types.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import {
  chartToneSchema,
  chartTypeSchema,
  dashboardMetricSchema,
  dashboardPeriodSchema,
  dashboardSourceKindSchema,
} from './dashboard.schemas.js';
import { birthdayEntrySchema } from './home-summary.schemas.js';

/** Измерение интерактивной кросс-фильтрации (Power BI click-to-filter, #1201). */
export const dashboardFilterDimensionSchema = z.enum([
  'projectId',
  'taskStatus',
  'taskPriority',
  'taskTypeId',
  'userId',
  'departmentId',
  'letterDirection',
  'absenceType',
  'weekStart',
]);
export type DashboardFilterDimension = z.infer<typeof dashboardFilterDimensionSchema>;

/** Набор активных кросс-фильтров полотна, применяемых поверх RBAC-границ (I8, I7). */
export const dashboardCrossFiltersSchema = z.object({
  projectId: z.uuid().optional(),
  taskStatus: z.enum(['backlog', 'active', 'paused', 'done', 'closed']).optional(),
  taskPriority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  taskTypeId: z.uuid().optional(),
  userId: z.uuid().optional(),
  departmentId: z.union([z.uuid(), z.literal('no-department')]).optional(),
  letterDirection: z.enum(['incoming', 'outgoing']).optional(),
  absenceType: absenceTypeSchema.optional(),
  weekStart: z.iso.date().optional(),
});
export type DashboardCrossFilters = z.infer<typeof dashboardCrossFiltersSchema>;

/** Тело `POST /home/widgets/query` — декларативный запрос данных виджета (#1201). */
export const widgetQueryBodySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('kpi'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    period: dashboardPeriodSchema,
    filters: dashboardCrossFiltersSchema.optional(),
  }),
  z.object({
    kind: z.literal('chart'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    period: dashboardPeriodSchema,
    filters: dashboardCrossFiltersSchema.optional(),
  }),
  z.object({
    kind: z.literal('leaderboard'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    period: dashboardPeriodSchema,
    limit: z.number().int().min(3).max(15),
    filters: dashboardCrossFiltersSchema.optional(),
  }),
  z.object({
    kind: z.literal('news_feed'),
    channelId: z.uuid().nullable(),
    limit: z.number().int().min(3).max(15),
  }),
  z.object({
    kind: z.literal('absences_today'),
    showUpcoming: z.boolean(),
    limit: z.number().int().min(3).max(20),
  }),
  z.object({
    kind: z.literal('birthdays'),
    daysAhead: z.number().int().min(7).max(31),
    limit: z.number().int().min(3).max(20),
  }),
]);
export type WidgetQueryBody = z.infer<typeof widgetQueryBodySchema>;

/** Точка графика (серия Apache ECharts). */
export const chartPointSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.number(),
  secondaryValue: z.number().optional(),
  tone: chartToneSchema.optional(),
});
export type ChartPoint = z.infer<typeof chartPointSchema>;

/** Строка рейтинга (лидерборда). */
export const leaderboardRowSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  sublabel: z.string().optional(),
  value: z.number(),
  unit: z.string().optional(),
  user: userRefSchema.optional(),
  linkTo: z.string().optional(),
});
export type LeaderboardRow = z.infer<typeof leaderboardRowSchema>;

/** Пост новостного канала чата. */
export const newsFeedItemSchema = z.object({
  id: z.uuid(),
  seq: z.number().int().min(1),
  text: z.string(),
  author: userRefSchema,
  createdAt: z.string(),
  attachmentCount: z.number().int().min(0),
});
export type NewsFeedItem = z.infer<typeof newsFeedItemSchema>;

/** Строка виджета «Кого нет сегодня». */
export const dashboardAbsenceItemSchema = z.object({
  user: userRefSchema,
  type: absenceTypeSchema,
  startDate: z.iso.date(),
  endDate: z.iso.date().nullable(),
  isCurrent: z.boolean(),
});
export type DashboardAbsenceItem = z.infer<typeof dashboardAbsenceItemSchema>;

/** Статус выполнения запроса виджета (деградация изолирована на уровне виджета). */
export const widgetQueryStatusSchema = z.enum([
  'ok',
  'empty',
  'module_disabled',
  'channel_unavailable',
  'no_access',
]);
export type WidgetQueryStatus = z.infer<typeof widgetQueryStatusSchema>;

/** Полезная нагрузка результата виджета (дискриминирована по `kind`). */
export const widgetQueryPayloadSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('kpi'),
    value: z.number(),
    unit: z.string().optional(),
    previousValue: z.number().nullable(),
    deltaPercent: z.number().nullable(),
    hint: z.string().optional(),
  }),
  z.object({
    kind: z.literal('chart'),
    unit: z.string().optional(),
    points: z.array(chartPointSchema),
    total: z.number().optional(),
  }),
  z.object({
    kind: z.literal('leaderboard'),
    unit: z.string().optional(),
    rows: z.array(leaderboardRowSchema),
  }),
  z.object({
    kind: z.literal('news_feed'),
    channelId: z.uuid().nullable(),
    channelTitle: z.string().nullable(),
    items: z.array(newsFeedItemSchema),
  }),
  z.object({
    kind: z.literal('absences_today'),
    todayCount: z.number().int().min(0),
    items: z.array(dashboardAbsenceItemSchema),
  }),
  z.object({
    kind: z.literal('birthdays'),
    items: z.array(birthdayEntrySchema),
  }),
]);
export type WidgetQueryPayload = z.infer<typeof widgetQueryPayloadSchema>;

/** Ответ `POST /home/widgets/query`. */
export const widgetQueryResultSchema = z.object({
  status: widgetQueryStatusSchema,
  generatedAt: z.string(),
  data: widgetQueryPayloadSchema.nullable(),
});
export type WidgetQueryResult = z.infer<typeof widgetQueryResultSchema>;

/** Описание доступной BI-метрики для инспектора редактора и кросс-фильтрации. */
export const dashboardMetricMetaSchema = z.object({
  metric: dashboardMetricSchema,
  source: dashboardSourceKindSchema,
  supportedKinds: z.array(z.enum(['kpi', 'chart', 'leaderboard'])),
  defaultChartType: chartTypeSchema.optional(),
  unit: z.string().optional(),
  filterDimension: dashboardFilterDimensionSchema.optional(),
});
export type DashboardMetricMeta = z.infer<typeof dashboardMetricMetaSchema>;

/** Открытый канал мессенджера, доступный для выбора в виджете новостей. */
export const dashboardOpenChannelSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1),
  memberCount: z.number().int().min(0),
});
export type DashboardOpenChannel = z.infer<typeof dashboardOpenChannelSchema>;

/** Ответ `GET /home/sources`: метаданные источников для редактора. */
export const dashboardSourcesResponseSchema = z.object({
  enabledSources: z.array(dashboardSourceKindSchema),
  metrics: z.array(dashboardMetricMetaSchema),
  openChannels: z.array(dashboardOpenChannelSchema),
});
export type DashboardSourcesResponse = z.infer<typeof dashboardSourcesResponseSchema>;
