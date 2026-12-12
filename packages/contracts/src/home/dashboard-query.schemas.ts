import { z } from 'zod';

import { absenceTypeSchema } from '../absences/absence-types.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import {
  biBuilderQuerySchema,
  dashboardCustomRangeSchema,
  dashboardScopeContextSchema,
} from './dashboard-builder.schemas.js';
import {
  chartToneSchema,
  chartTypeSchema,
  dashboardMetricSchema,
  dashboardPeriodSchema,
  dashboardSourceKindSchema,
} from './dashboard.schemas.js';
import { birthdayEntrySchema } from './home-summary.schemas.js';

/** Измерение интерактивной кросс-фильтрации (Power BI click-to-filter, #1201, #1466). */
export const dashboardFilterDimensionSchema = z.enum([
  'portfolioId',
  'projectId',
  'projectStatus',
  'projectTypeId',
  'taskStatus',
  'taskPriority',
  'taskTypeId',
  'userId',
  'departmentId',
  'letterDirection',
  'letterStageId',
  'absenceType',
  'weekStart',
  'customField',
]);
export type DashboardFilterDimension = z.infer<typeof dashboardFilterDimensionSchema>;

/** Набор активных кросс-фильтров и глобальных фильтров полотна поверх RBAC (I8, I7). */
export const dashboardCrossFiltersSchema = z.object({
  portfolioId: z.union([z.uuid(), z.literal('no-portfolio')]).optional(),
  projectId: z.uuid().optional(),
  projectStatus: z.enum(['active', 'completed', 'archived']).optional(),
  projectTypeId: z.uuid().optional(),
  taskStatus: z.enum(['backlog', 'active', 'paused', 'done', 'closed']).optional(),
  taskPriority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  taskTypeId: z.uuid().optional(),
  userId: z.uuid().optional(),
  departmentId: z.union([z.uuid(), z.literal('no-department')]).optional(),
  letterDirection: z.enum(['incoming', 'outgoing']).optional(),
  letterStageId: z.uuid().optional(),
  absenceType: absenceTypeSchema.optional(),
  weekStart: z.iso.date().optional(),
  /** Фильтры по кастомным атрибутам (`cf.<uuid>` → значение). */
  customFilters: z.record(z.string().min(1).max(80), z.string().max(200)).optional(),
});
export type DashboardCrossFilters = z.infer<typeof dashboardCrossFiltersSchema>;

/** Общие поля BI-запроса виджета. */
const biQueryContextFields = {
  period: dashboardPeriodSchema,
  customRange: dashboardCustomRangeSchema.optional(),
  filters: dashboardCrossFiltersSchema.optional(),
  scopeContext: dashboardScopeContextSchema.optional(),
};

/** Тело `POST /home/widgets/query` и `POST /reports/:id/widgets/query` (#1201, #1466). */
export const widgetQueryBodySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('kpi'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    builderQuery: biBuilderQuerySchema.optional(),
    showSparkline: z.boolean().optional(),
    ...biQueryContextFields,
  }),
  z.object({
    kind: z.literal('chart'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    builderQuery: biBuilderQuerySchema.optional(),
    cumulative: z.boolean().optional(),
    ...biQueryContextFields,
  }),
  z.object({
    kind: z.literal('leaderboard'),
    source: dashboardSourceKindSchema,
    metric: dashboardMetricSchema,
    builderQuery: biBuilderQuerySchema.optional(),
    limit: z.number().int().min(3).max(15),
    ...biQueryContextFields,
  }),
  z.object({
    kind: z.literal('pivot'),
    builderQuery: biBuilderQuerySchema,
    ...biQueryContextFields,
  }),
  z.object({
    kind: z.literal('table'),
    builderQuery: biBuilderQuerySchema,
    limit: z.number().int().min(5).max(50),
    ...biQueryContextFields,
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
    scopeContext: dashboardScopeContextSchema.optional(),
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
  sizeValue: z.number().optional(),
  tone: chartToneSchema.optional(),
});
export type ChartPoint = z.infer<typeof chartPointSchema>;

/** Одна серия многосерийного/комбинированного графика (Stacked, Grouped, Combo, Multi-line). */
export const chartSeriesSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  values: z.array(z.number()),
  tone: chartToneSchema.optional(),
  renderAs: z.enum(['bar', 'line', 'area']).optional(),
});
export type ChartSeries = z.infer<typeof chartSeriesSchema>;

/** Матрица тепловой карты (Heatmap). */
export const chartHeatmapSchema = z.object({
  xLabels: z.array(z.string()),
  yLabels: z.array(z.string()),
  /** Кортежи `[xIndex, yIndex, value]`. */
  cells: z.array(z.tuple([z.number().int(), z.number().int(), z.number()])),
});
export type ChartHeatmap = z.infer<typeof chartHeatmapSchema>;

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

/** Строка табличного виджета (мини-списка). */
export const widgetTableRowSchema = z.object({
  id: z.string().min(1),
  entityKind: z.enum([
    'task',
    'project',
    'letter',
    'folder',
    'registry_row',
    'user',
    'absence',
    'counterparty',
    'file',
    'kb_page',
  ]),
  route: z.string().optional(),
  cells: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
});
export type WidgetTableRow = z.infer<typeof widgetTableRowSchema>;

/** Статус выполнения запроса виджета (деградация изолирована на уровне виджета). */
export const widgetQueryStatusSchema = z.enum([
  'ok',
  'empty',
  'module_disabled',
  'channel_unavailable',
  'no_access',
  'timeout',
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
    sparkline: z.array(z.number()).optional(),
  }),
  z.object({
    kind: z.literal('chart'),
    unit: z.string().optional(),
    points: z.array(chartPointSchema),
    total: z.number().optional(),
    categories: z.array(z.string()).optional(),
    series: z.array(chartSeriesSchema).optional(),
    heatmap: chartHeatmapSchema.optional(),
    warning: z.string().optional(),
  }),
  z.object({
    kind: z.literal('leaderboard'),
    unit: z.string().optional(),
    rows: z.array(leaderboardRowSchema),
  }),
  z.object({
    kind: z.literal('pivot'),
    unit: z.string().optional(),
    rowLabels: z.array(z.string()),
    colLabels: z.array(z.string()),
    cells: z.array(z.array(z.number().nullable())),
    rowTotals: z.array(z.number()),
    colTotals: z.array(z.number()),
    grandTotal: z.number(),
    warning: z.string().optional(),
  }),
  z.object({
    kind: z.literal('table'),
    columns: z.array(z.object({ key: z.string(), label: z.string() })),
    rows: z.array(widgetTableRowSchema),
    total: z.number().int().min(0),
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

/** Ответ `POST /home/widgets/query` и `POST /reports/:id/widgets/query`. */
export const widgetQueryResultSchema = z.object({
  status: widgetQueryStatusSchema,
  generatedAt: z.string(),
  data: widgetQueryPayloadSchema.nullable(),
});
export type WidgetQueryResult = z.infer<typeof widgetQueryResultSchema>;

/** Запрос Drill-down «Показать записи» (`POST .../widgets/drilldown`). */
export const drilldownQueryBodySchema = z.object({
  query: widgetQueryBodySchema,
  bucketKey: z.string().max(200).optional(),
  seriesKey: z.string().max(200).optional(),
  dimension: dashboardFilterDimensionSchema.optional(),
  limit: z.number().int().min(5).max(50).default(25),
});
export type DrilldownQueryBody = z.infer<typeof drilldownQueryBodySchema>;

/** Одна запись в выдвижной панели Drill-down. */
export const drilldownRecordSchema = z.object({
  id: z.string().min(1),
  entityKind: z.enum([
    'task',
    'project',
    'letter',
    'folder',
    'registry_row',
    'user',
    'absence',
    'counterparty',
    'file',
    'kb_page',
  ]),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  badge: z.string().optional(),
  meta: z.string().optional(),
  route: z.string().optional(),
});
export type DrilldownRecord = z.infer<typeof drilldownRecordSchema>;

/** Ответ `POST .../widgets/drilldown`. */
export const drilldownResponseSchema = z.object({
  title: z.string(),
  total: z.number().int().min(0),
  items: z.array(drilldownRecordSchema),
});
export type DrilldownResponse = z.infer<typeof drilldownResponseSchema>;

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
