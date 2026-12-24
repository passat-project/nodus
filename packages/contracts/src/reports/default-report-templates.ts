import type { DashboardDocumentV2, WidgetIcon } from '../home/dashboard.schemas.js';
import {
  defaultPersonalLaborReportDocument,
  PERSONAL_LABOR_TEMPLATE_CODE,
} from './default-report-personal.js';
import {
  defaultLaborReportDocument,
  defaultProjectReportDocument,
} from './default-report-template-docs.js';
import type { ReportScopeKind, ReportSection } from './report.schemas.js';

export {
  defaultLaborReportDocument,
  defaultPersonalLaborReportDocument,
  defaultProjectReportDocument,
  PERSONAL_LABOR_TEMPLATE_CODE,
};

/**
 * Системные шаблоны и отчёты «засев один раз» (#1466, эпик #40, ADR-0021):
 * единый источник для серверного сидера (`ReportsCatalogSeeder`), MSW-моков
 * и галереи шаблонов в редакторе.
 */
export interface SystemReportSeedDef {
  readonly code: string;
  readonly section: ReportSection;
  readonly scopeKind: ReportScopeKind;
  readonly title: string;
  readonly description: string;
  readonly icon: WidgetIcon;
  readonly visibleToAll: boolean;
  readonly document: () => DashboardDocumentV2;
}

/** 2. Шаблон портфеля «Сводка по портфелю» (`scopeKind: 'portfolio'`). */
export function defaultPortfolioReportDocument(): DashboardDocumentV2 {
  return {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'full' },
    defaults: { period: '90d' },
    globalFilters: [{ id: 'gf-portfolio', dimension: 'portfolioId', label: 'Портфель' }],
    pages: [
      {
        id: 'main',
        title: 'Основная',
        widgets: [
          {
            id: 'port-kpi-active',
            kind: 'kpi',
            title: 'Договоры в работе',
            subtitle: 'Активные проекты портфеля',
            layout: { x: 0, y: 0, w: 3, h: 3 },
            source: 'projects',
            metric: 'projects_active',
            period: 'all',
            tone: 'chart-1',
            icon: 'building',
          },
          {
            id: 'port-kpi-issued',
            kind: 'kpi',
            title: 'Готовность комплектов',
            subtitle: 'Сводная доля выданных комплектов',
            layout: { x: 3, y: 0, w: 3, h: 3 },
            source: 'projects',
            metric: 'folders_issued_ratio',
            period: 'all',
            tone: 'chart-2',
            icon: 'folder',
            targetValue: 100,
          },
          {
            id: 'port-kpi-hours',
            kind: 'kpi',
            title: 'Списано часов',
            subtitle: 'Трудозатраты по всем договорам',
            layout: { x: 6, y: 0, w: 3, h: 3 },
            source: 'tasks',
            metric: 'labor_hours_total',
            period: 'inherit',
            tone: 'chart-3',
            icon: 'clock',
            showSparkline: true,
          },
          {
            id: 'port-kpi-overdue',
            kind: 'kpi',
            title: 'Просроченные задачи',
            subtitle: 'Срывы сроков по портфелю',
            layout: { x: 9, y: 0, w: 3, h: 3 },
            source: 'tasks',
            metric: 'tasks_overdue',
            period: 'all',
            tone: 'chart-6',
            icon: 'flame',
          },
          {
            id: 'port-chart-projects-hours',
            kind: 'chart',
            title: 'Топ договоров по часам',
            subtitle: 'Распределение трудозатрат по проектам портфеля',
            layout: { x: 0, y: 3, w: 7, h: 7 },
            source: 'tasks',
            metric: 'projects_top_hours',
            chartType: 'horizontal_bar',
            period: 'inherit',
            tone: 'chart-1',
          },
          {
            id: 'port-chart-status',
            kind: 'chart',
            title: 'Договоры по статусам',
            subtitle: 'Состояние портфеля',
            layout: { x: 7, y: 3, w: 5, h: 7 },
            source: 'projects',
            metric: 'projects_by_status',
            chartType: 'donut',
            period: 'all',
            tone: 'chart-2',
            showLegend: true,
          },
        ],
      },
    ],
  };
}

/** 4. Общий отчёт «Контроль корреспонденции». */
export function defaultCorrespondenceReportDocument(): DashboardDocumentV2 {
  return {
    schemaVersion: 2,
    layoutSettings: { widthMode: 'standard' },
    defaults: { period: '30d' },
    globalFilters: [{ id: 'gf-dir', dimension: 'letterDirection', label: 'Направление' }],
    pages: [
      {
        id: 'main',
        title: 'Основная',
        widgets: [
          {
            id: 'cor-kpi-in',
            kind: 'kpi',
            title: 'Входящие письма',
            subtitle: 'Зарегистрировано за период',
            layout: { x: 0, y: 0, w: 3, h: 3 },
            source: 'correspondence',
            metric: 'letters_incoming',
            period: 'inherit',
            tone: 'chart-1',
            icon: 'mail',
            showSparkline: true,
          },
          {
            id: 'cor-kpi-out',
            kind: 'kpi',
            title: 'Исходящие письма',
            subtitle: 'Отправлено за период',
            layout: { x: 3, y: 0, w: 3, h: 3 },
            source: 'correspondence',
            metric: 'letters_outgoing',
            period: 'inherit',
            tone: 'chart-2',
            icon: 'mail',
          },
          {
            id: 'cor-kpi-overdue',
            kind: 'kpi',
            title: 'Просрочка ответа',
            subtitle: 'Истёк срок ответа по письмам',
            layout: { x: 6, y: 0, w: 3, h: 3 },
            source: 'correspondence',
            metric: 'letters_overdue',
            period: 'all',
            tone: 'chart-6',
            icon: 'flame',
          },
          {
            id: 'cor-kpi-assign',
            kind: 'kpi',
            title: 'Исполнение поручений',
            subtitle: 'Доля закрытых поручений по письмам',
            layout: { x: 9, y: 0, w: 3, h: 3 },
            source: 'correspondence',
            metric: 'letters_assignments_completion',
            period: 'inherit',
            tone: 'chart-3',
            icon: 'tasks',
            targetValue: 100,
          },
          {
            id: 'cor-chart-funnel',
            kind: 'chart',
            title: 'Воронка стадий писем',
            subtitle: 'Распределение по этапам обработки',
            layout: { x: 0, y: 3, w: 6, h: 7 },
            source: 'correspondence',
            metric: 'letters_by_stage',
            chartType: 'funnel',
            period: 'inherit',
            tone: 'chart-4',
          },
          {
            id: 'cor-chart-trend',
            kind: 'chart',
            title: 'Динамика переписки',
            subtitle: 'Письма по неделям',
            layout: { x: 6, y: 3, w: 6, h: 7 },
            source: 'correspondence',
            metric: 'letters_trend',
            chartType: 'area',
            period: 'inherit',
            tone: 'chart-1',
          },
        ],
      },
    ],
  };
}

/** Каталог из 5 системных шаблонов и отчётов для посева «один раз». */
export const SYSTEM_REPORT_TEMPLATES: readonly SystemReportSeedDef[] = [
  {
    code: PERSONAL_LABOR_TEMPLATE_CODE,
    section: 'templates',
    scopeKind: 'personal',
    title: 'Мои трудозатраты',
    description: 'Личные списания времени за сегодня и период, разбивка по проектам и задачам',
    icon: 'clock',
    visibleToAll: true,
    document: defaultPersonalLaborReportDocument,
  },
  {
    code: 'sys-template-project-contract',
    section: 'templates',
    scopeKind: 'project',
    title: 'Отчёт по договору',
    description: 'Готовность комплектов, план и факт часов, просрочки и письма проекта',
    icon: 'folder',
    visibleToAll: true,
    document: defaultProjectReportDocument,
  },
  {
    code: 'sys-template-portfolio-summary',
    section: 'templates',
    scopeKind: 'portfolio',
    title: 'Сводка по портфелю',
    description: 'Сводные показатели всех договоров выбранного портфеля',
    icon: 'building',
    visibleToAll: true,
    document: defaultPortfolioReportDocument,
  },
  {
    code: 'sys-shared-labor-overtime',
    section: 'shared',
    scopeKind: 'company',
    title: 'Трудозатраты и переработки',
    description: 'План vs факт, загрузка подразделений и сводная матрица часов',
    icon: 'clock',
    visibleToAll: true,
    document: defaultLaborReportDocument,
  },
  {
    code: 'sys-shared-correspondence',
    section: 'shared',
    scopeKind: 'company',
    title: 'Контроль корреспонденции',
    description: 'Входящие, исходящие, просрочки ответа и исполнение поручений',
    icon: 'mail',
    visibleToAll: true,
    document: defaultCorrespondenceReportDocument,
  },
];
