import type { DashboardDocumentV2 } from '../home/dashboard.schemas.js';

/** Код системного шаблона и автопосева личного отчёта «Мои трудозатраты» (#1843). */
export const PERSONAL_LABOR_TEMPLATE_CODE = 'sys-template-my-labor';

/**
 * Стартовый личный дашборд трудозатрат сотрудника (`scopeKind: 'personal'`, #1843):
 * - верхний ряд KPI: часы за сегодня, за выбранный период (по умолчанию «Эта неделя»),
 *   мои задачи в работе и закрытые за период;
 * - средний ряд: динамика списаний по дням и структура часов по проектам;
 * - нижний ряд: рейтинг трудозатрат по задачам и журнал списаний с переходом в карточку задачи;
 * - фильтры шапки: Проект, Статус задачи, Тип задачи.
 */
export function defaultPersonalLaborReportDocument(): DashboardDocumentV2 {
  return {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'full' },
    defaults: { period: 'this_week' },
    globalFilters: [
      { id: 'gf-my-proj', dimension: 'projectId', label: 'Проект' },
      { id: 'gf-my-status', dimension: 'taskStatus', label: 'Статус задачи' },
      { id: 'gf-my-type', dimension: 'taskTypeId', label: 'Тип задачи' },
    ],
    pages: [
      {
        id: 'main',
        title: 'Основная',
        widgets: [
          {
            id: 'my-kpi-today',
            kind: 'kpi',
            title: 'Сегодня',
            subtitle: 'Мои списанные часы за сегодня',
            layout: { x: 0, y: 0, w: 3, h: 3 },
            source: 'tasks',
            metric: 'labor_hours_total',
            period: 'today',
            tone: 'chart-1',
            icon: 'clock',
          },
          {
            id: 'my-kpi-period',
            kind: 'kpi',
            title: 'За период',
            subtitle: 'Мои часы за выбранный период',
            layout: { x: 3, y: 0, w: 3, h: 3 },
            source: 'tasks',
            metric: 'labor_hours_total',
            period: 'inherit',
            tone: 'chart-2',
            icon: 'chart',
            showSparkline: true,
          },
          {
            id: 'my-kpi-active',
            kind: 'kpi',
            title: 'В работе',
            subtitle: 'Мои активные задачи',
            layout: { x: 6, y: 0, w: 3, h: 3 },
            source: 'tasks',
            metric: 'tasks_active',
            period: 'all',
            tone: 'chart-3',
            icon: 'tasks',
            linkTo: '/tasks',
          },
          {
            id: 'my-kpi-done',
            kind: 'kpi',
            title: 'Закрыто задач',
            subtitle: 'Выполнено за выбранный период',
            layout: { x: 9, y: 0, w: 3, h: 3 },
            source: 'tasks',
            metric: 'tasks_completed',
            period: 'inherit',
            tone: 'chart-4',
            icon: 'sparkles',
          },
          {
            id: 'my-chart-days',
            kind: 'chart',
            title: 'Списания по дням',
            subtitle: 'Распределение моих часов по календарным дням',
            layout: { x: 0, y: 3, w: 7, h: 7 },
            source: 'tasks',
            metric: 'labor_hours_trend',
            dataMode: 'builder',
            chartType: 'bar',
            builderQuery: {
              entity: 'time_entries',
              measures: [{ fn: 'sum', field: 'minutes', label: 'Время' }],
              groupBy: { field: 'date', dateBucket: 'day' },
              where: [],
              sortBy: 'label_asc',
              limit: 31,
            },
            period: 'inherit',
            tone: 'chart-1',
          },
          {
            id: 'my-chart-projects',
            kind: 'chart',
            title: 'Часы по проектам',
            subtitle: 'Структура моих трудозатрат по договорам и проектам',
            layout: { x: 7, y: 3, w: 5, h: 7 },
            source: 'tasks',
            metric: 'projects_top_hours',
            dataMode: 'builder',
            chartType: 'donut',
            builderQuery: {
              entity: 'time_entries',
              measures: [{ fn: 'sum', field: 'minutes', label: 'Время' }],
              groupBy: { field: 'projectId' },
              where: [],
              sortBy: 'value_desc',
              limit: 10,
            },
            period: 'inherit',
            tone: 'chart-2',
            showLegend: true,
          },
          {
            id: 'my-leader-tasks',
            kind: 'leaderboard',
            title: 'Трудозатраты по задачам',
            subtitle: 'Мои задачи с наибольшим списанным временем',
            layout: { x: 0, y: 10, w: 6, h: 7 },
            source: 'tasks',
            metric: 'labor_by_user',
            dataMode: 'builder',
            builderQuery: {
              entity: 'time_entries',
              measures: [{ fn: 'sum', field: 'minutes', label: 'Время' }],
              groupBy: { field: 'taskId' },
              where: [],
              sortBy: 'value_desc',
              limit: 15,
            },
            period: 'inherit',
            limit: 15,
            tone: 'chart-3',
          },
          {
            id: 'my-table-entries',
            kind: 'table',
            title: 'Журнал списаний',
            subtitle: 'Последние записи времени по моим задачам',
            layout: { x: 6, y: 10, w: 6, h: 7 },
            builderQuery: {
              entity: 'time_entries',
              measures: [{ fn: 'sum', field: 'minutes', label: 'Время' }],
              where: [],
              sortBy: 'value_desc',
              limit: 20,
              columns: ['date', 'taskId', 'projectId', 'minutes'],
            },
            period: 'inherit',
            limit: 20,
          },
        ],
      },
    ],
  };
}
