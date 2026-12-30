import { z } from 'zod';

import {
  chartTypeSchema,
  dashboardMetricSchema,
  dashboardSourceKindSchema,
} from './dashboard.schemas.js';
import { widgetValueFormatSchema } from './duration-format.js';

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
  valueFormat: widgetValueFormatSchema.optional(),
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
