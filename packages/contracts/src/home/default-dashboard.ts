import type { DashboardDocumentV2 } from './dashboard.schemas.js';
import type { DashboardMetricMeta } from './dashboard-query.schemas.js';
import { defaultHomeDashboardWidgets } from './default-dashboard-widgets.js';

/**
 * Справочник поддерживаемых BI-метрик (32 базовые + 12 новых) и стартовый
 * корпоративный пресет Главной v2 (#1201, #1466, эпик #40).
 */

/** Каталог BI-метрик по источникам (какие виды виджетов поддерживает каждая метрика). */
export const DASHBOARD_METRIC_CATALOG: readonly DashboardMetricMeta[] = [
  // Сотрудники
  { metric: 'employees_active', source: 'directory', supportedKinds: ['kpi'] },
  { metric: 'employees_remote', source: 'directory', supportedKinds: ['kpi'] },
  {
    metric: 'employees_by_department',
    source: 'directory',
    supportedKinds: ['chart', 'leaderboard'],
    defaultChartType: 'horizontal_bar',
    filterDimension: 'departmentId',
  },
  // Проекты и папки
  { metric: 'projects_total', source: 'projects', supportedKinds: ['kpi'] },
  { metric: 'projects_active', source: 'projects', supportedKinds: ['kpi'] },
  { metric: 'projects_completed', source: 'projects', supportedKinds: ['kpi'] },
  {
    metric: 'projects_by_status',
    source: 'projects',
    supportedKinds: ['chart'],
    defaultChartType: 'donut',
    filterDimension: 'projectStatus',
  },
  {
    metric: 'projects_by_type',
    source: 'projects',
    supportedKinds: ['chart', 'leaderboard'],
    defaultChartType: 'bar',
    filterDimension: 'projectTypeId',
  },
  {
    metric: 'projects_by_portfolio',
    source: 'projects',
    supportedKinds: ['chart', 'leaderboard'],
    defaultChartType: 'horizontal_bar',
    filterDimension: 'portfolioId',
  },
  {
    metric: 'projects_top_tasks',
    source: 'tasks',
    supportedKinds: ['leaderboard', 'chart'],
    defaultChartType: 'horizontal_bar',
    filterDimension: 'projectId',
  },
  {
    metric: 'projects_top_hours',
    source: 'tasks',
    supportedKinds: ['leaderboard', 'chart'],
    defaultChartType: 'horizontal_bar',
    valueFormat: 'duration_minutes',
    filterDimension: 'projectId',
  },
  {
    metric: 'folders_issued_ratio',
    source: 'projects',
    supportedKinds: ['kpi', 'chart'],
    defaultChartType: 'gauge',
    unit: '%',
  },
  // Задачи и трудозатраты
  { metric: 'tasks_total', source: 'tasks', supportedKinds: ['kpi'] },
  { metric: 'tasks_active', source: 'tasks', supportedKinds: ['kpi'] },
  { metric: 'tasks_overdue', source: 'tasks', supportedKinds: ['kpi'] },
  { metric: 'tasks_completed', source: 'tasks', supportedKinds: ['kpi'] },
  {
    metric: 'tasks_by_status',
    source: 'tasks',
    supportedKinds: ['chart'],
    defaultChartType: 'donut',
    filterDimension: 'taskStatus',
  },
  {
    metric: 'tasks_by_priority',
    source: 'tasks',
    supportedKinds: ['chart'],
    defaultChartType: 'bar',
    filterDimension: 'taskPriority',
  },
  {
    metric: 'tasks_by_type',
    source: 'tasks',
    supportedKinds: ['chart', 'leaderboard'],
    defaultChartType: 'horizontal_bar',
    filterDimension: 'taskTypeId',
  },
  {
    metric: 'tasks_completed_trend',
    source: 'tasks',
    supportedKinds: ['chart'],
    defaultChartType: 'area',
    filterDimension: 'weekStart',
  },
  {
    metric: 'labor_hours_total',
    source: 'tasks',
    supportedKinds: ['kpi'],
    valueFormat: 'duration_minutes',
  },
  {
    metric: 'tasks_plan_hours_total',
    source: 'tasks',
    supportedKinds: ['kpi'],
    valueFormat: 'duration_minutes',
  },
  {
    metric: 'labor_hours_trend',
    source: 'tasks',
    supportedKinds: ['chart'],
    defaultChartType: 'bar',
    valueFormat: 'duration_minutes',
    filterDimension: 'weekStart',
  },
  {
    metric: 'labor_plan_vs_fact',
    source: 'tasks',
    supportedKinds: ['chart'],
    defaultChartType: 'grouped_bar',
    valueFormat: 'duration_minutes',
    filterDimension: 'projectId',
  },
  {
    metric: 'labor_by_user',
    source: 'tasks',
    supportedKinds: ['leaderboard', 'chart'],
    defaultChartType: 'horizontal_bar',
    valueFormat: 'duration_minutes',
    filterDimension: 'userId',
  },
  {
    metric: 'overtime_by_user',
    source: 'tasks',
    supportedKinds: ['leaderboard', 'chart'],
    defaultChartType: 'horizontal_bar',
    valueFormat: 'duration_minutes',
    filterDimension: 'userId',
  },
  {
    metric: 'department_load_vs_norm',
    source: 'tasks',
    supportedKinds: ['chart', 'leaderboard'],
    defaultChartType: 'grouped_bar',
    valueFormat: 'duration_minutes',
    filterDimension: 'departmentId',
  },
  // Корреспонденция
  { metric: 'letters_incoming', source: 'correspondence', supportedKinds: ['kpi'] },
  { metric: 'letters_outgoing', source: 'correspondence', supportedKinds: ['kpi'] },
  { metric: 'letters_new_queue', source: 'correspondence', supportedKinds: ['kpi'] },
  { metric: 'letters_overdue', source: 'correspondence', supportedKinds: ['kpi'] },
  {
    metric: 'letters_by_direction',
    source: 'correspondence',
    supportedKinds: ['chart'],
    defaultChartType: 'donut',
    filterDimension: 'letterDirection',
  },
  {
    metric: 'letters_by_stage',
    source: 'correspondence',
    supportedKinds: ['chart'],
    defaultChartType: 'funnel',
    filterDimension: 'letterStageId',
  },
  {
    metric: 'letters_trend',
    source: 'correspondence',
    supportedKinds: ['chart'],
    defaultChartType: 'line',
    filterDimension: 'weekStart',
  },
  {
    metric: 'letters_assignments_completion',
    source: 'correspondence',
    supportedKinds: ['kpi', 'chart'],
    defaultChartType: 'gauge',
    unit: '%',
  },
  {
    metric: 'letters_spent_hours',
    source: 'correspondence',
    supportedKinds: ['kpi'],
    valueFormat: 'duration_minutes',
  },
  // Процессы и SLA
  {
    metric: 'tasks_avg_stage_hours',
    source: 'workflows',
    supportedKinds: ['chart', 'kpi'],
    defaultChartType: 'horizontal_bar',
    valueFormat: 'duration_minutes',
  },
  {
    metric: 'tasks_return_count',
    source: 'workflows',
    supportedKinds: ['kpi', 'chart'],
    defaultChartType: 'bar',
  },
  // Отсутствия
  { metric: 'absences_today_count', source: 'absences', supportedKinds: ['kpi'] },
  {
    metric: 'absences_by_type',
    source: 'absences',
    supportedKinds: ['chart'],
    defaultChartType: 'donut',
    filterDimension: 'absenceType',
  },
  // Файлы, БЗ и CRM
  { metric: 'files_storage_bytes_total', source: 'files', supportedKinds: ['kpi'], unit: 'МБ' },
  {
    metric: 'files_by_mime_group',
    source: 'files',
    supportedKinds: ['chart'],
    defaultChartType: 'treemap',
    unit: 'МБ',
  },
  {
    metric: 'kb_pages_by_status',
    source: 'kb',
    supportedKinds: ['chart'],
    defaultChartType: 'donut',
  },
  {
    metric: 'crm_top_counterparties',
    source: 'crm',
    supportedKinds: ['leaderboard', 'chart'],
    defaultChartType: 'horizontal_bar',
  },
];

/**
 * Системный корпоративный пресет Главной v2 (#1466):
 * показывает новые возможности (KPI со спарклайнами и целями, комбинированный
 * график «План vs Факт», чистая стандартная ширина полотна).
 */
export function defaultHomeDashboardDocument(): DashboardDocumentV2 {
  return {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'standard' },
    defaults: { period: '30d' },
    globalFilters: [],
    pages: [
      {
        id: 'main',
        title: 'Основная',
        widgets: defaultHomeDashboardWidgets(),
      },
    ],
  };
}
