import type {
  ChartPoint,
  ChartSeries,
  LeaderboardRow,
  WidgetQueryBody,
  WidgetQueryResult,
  WidgetValueFormat,
} from '@nodus/contracts';

import { demoLabor, demoStats } from './home.js';

/** Генерирует мок-результат для KPI-виджета. */
export function buildMockKpiResult(
  query: Extract<WidgetQueryBody, { kind: 'kpi' }>,
  scale: number,
  generatedAt: string,
): WidgetQueryResult {
  const s = (n: number) => Math.max(1, Math.round(n * scale));
  const kpiMap: Record<
    string,
    {
      value: number;
      prev: number | null;
      unit?: string;
      valueFormat?: WidgetValueFormat;
      spark?: number[];
    }
  > = {
    employees_active: {
      value: demoStats.employeeCount,
      prev: null,
      spark: [164, 166, 168, 169, 171, 172],
    },
    employees_remote: { value: 14, prev: 12, spark: [10, 11, 13, 12, 14, 14] },
    projects_total: { value: s(38), prev: s(34), spark: [30, 32, 33, 35, 36, 38] },
    projects_active: { value: s(24), prev: s(22), spark: [19, 20, 21, 22, 23, 24] },
    projects_completed: { value: s(6), prev: s(4), spark: [2, 3, 3, 4, 5, 6] },
    tasks_total: { value: s(312), prev: s(285), spark: [250, 265, 278, 290, 301, 312] },
    tasks_active: { value: s(84), prev: s(78), spark: [71, 74, 79, 82, 80, 84] },
    tasks_overdue: { value: s(5), prev: s(8), spark: [11, 9, 8, 7, 6, 5] },
    tasks_completed: { value: s(67), prev: s(54), spark: [42, 48, 51, 58, 63, 67] },
    labor_hours_total: {
      value: s(1420 * 60),
      prev: s(1280 * 60),
      valueFormat: 'duration_minutes',
      spark: [1080, 1140, 1210, 1290, 1360, 1420].map((h) => h * 60),
    },
    tasks_plan_hours_total: {
      value: s(1560 * 60),
      prev: s(1480 * 60),
      valueFormat: 'duration_minutes',
      spark: [1300, 1380, 1420, 1490, 1520, 1560].map((h) => h * 60),
    },
    folders_issued_ratio: { value: 78.4, prev: 71.2, unit: '%', spark: [58, 63, 67, 71, 75, 78.4] },
    letters_incoming: { value: s(42), prev: s(35), spark: [28, 31, 34, 37, 39, 42] },
    letters_outgoing: { value: s(29), prev: s(24), spark: [19, 21, 22, 25, 27, 29] },
    letters_new_queue: { value: s(3), prev: s(5), spark: [7, 6, 5, 4, 4, 3] },
    letters_overdue: { value: s(1), prev: s(3), spark: [4, 3, 3, 2, 2, 1] },
    letters_assignments_completion: {
      value: 91.5,
      prev: 86.0,
      unit: '%',
      spark: [82, 84, 86, 88, 90, 91.5],
    },
    letters_spent_hours: {
      value: s(184 * 60),
      prev: s(162 * 60),
      valueFormat: 'duration_minutes',
      spark: [130, 145, 155, 168, 176, 184].map((h) => h * 60),
    },
    tasks_avg_stage_hours: {
      value: 1116,
      prev: 1284,
      valueFormat: 'duration_minutes',
      spark: [1440, 1380, 1320, 1200, 1170, 1116],
    },
    tasks_return_count: { value: s(9), prev: s(14), spark: [16, 15, 13, 12, 10, 9] },
    absences_today_count: { value: 2, prev: null },
    files_storage_bytes_total: {
      value: 48.6,
      prev: 44.1,
      unit: 'ГБ',
      spark: [38, 40, 42, 44, 46, 48.6],
    },
  };
  const item = kpiMap[query.metric] ?? {
    value: s(28),
    prev: s(24),
    spark: [18, 21, 23, 25, 26, 28],
  };
  const delta =
    item.prev !== null && item.prev > 0
      ? Math.round(((item.value - item.prev) / item.prev) * 1000) / 10
      : null;
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'kpi',
      value: item.value,
      ...(item.unit ? { unit: item.unit } : {}),
      ...(item.valueFormat ? { valueFormat: item.valueFormat } : {}),
      previousValue: item.prev,
      deltaPercent: delta,
      // В моках отдаём спарклайн безусловно: `KpiWidget` сам решает, показывать ли его по `widget.showSparkline` (#2065).
      sparkline: item.spark,
    },
  };
}

/** Генерирует мок-результат для виджета рейтинга (`leaderboard`). */
export function buildMockLeaderboardResult(
  query: Extract<WidgetQueryBody, { kind: 'leaderboard' }>,
  scale: number,
  generatedAt: string,
): WidgetQueryResult {
  const s = (n: number) => Math.max(1, Math.round(n * scale));
  const isDurationLeaderboard =
    query.metric === 'overtime_by_user' || query.metric === 'labor_by_user';
  const rows: LeaderboardRow[] = isDurationLeaderboard
    ? demoLabor.topOvertime.slice(0, query.limit).map((e) => ({
        id: e.user.id,
        label: e.user.displayName,
        value: Math.round(e.hours * 60 * scale),
        valueFormat: 'duration_minutes' as const,
        user: e.user,
      }))
    : query.metric === 'crm_top_counterparties'
      ? [
          { id: 'cp-1', label: 'УКС Мингорисполкома', value: s(14), unit: 'дог.' },
          { id: 'cp-2', label: 'МАПИД Стройинвест', value: s(11), unit: 'дог.' },
          { id: 'cp-3', label: 'Белэнергосетьпроект', value: s(8), unit: 'дог.' },
          { id: 'cp-4', label: 'Минскпромстрой', value: s(6), unit: 'дог.' },
        ]
      : [
          {
            id: 'p-1',
            label: 'ЖК «Северный берег», корпус 4',
            value: s(36),
            linkTo: '/projects',
          },
          {
            id: 'p-2',
            label: 'Бизнес-центр на пр. Победителей',
            value: s(28),
            linkTo: '/projects',
          },
          { id: 'p-3', label: 'Реконструкция цеха №3', value: s(21), linkTo: '/projects' },
          {
            id: 'p-4',
            label: 'Школа на 1020 мест, мкр. Лошица',
            value: s(16),
            linkTo: '/projects',
          },
        ];
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'leaderboard',
      ...(isDurationLeaderboard ? { valueFormat: 'duration_minutes' as const } : {}),
      rows,
    },
  };
}

/** Генерирует мок-результат для графиков (`chart`), включая многосерийные и тренды. */
export function buildMockChartResult(
  query: Extract<WidgetQueryBody, { kind: 'chart' }>,
  scale: number,
  generatedAt: string,
): WidgetQueryResult {
  const s = (n: number) => Math.max(1, Math.round(n * scale));
  if (query.metric === 'labor_plan_vs_fact' || query.metric === 'department_load_vs_norm') {
    const categories = ['Архитектура', 'Конструкции', 'ОВ и ВК', 'Электрика', 'Генплан'];
    const planVals = [420, 510, 360, 290, 220].map((h) => s(h * 60));
    const factVals = [395, 548, 330, 275, 245].map((h) => s(h * 60));
    const series: ChartSeries[] = [
      {
        key: 'plan',
        label: 'План',
        values: planVals,
        tone: 'chart-1',
        renderAs: 'bar',
        valueFormat: 'duration_minutes',
      },
      {
        key: 'fact',
        label: 'Факт',
        values: factVals,
        tone: 'chart-2',
        renderAs: 'bar',
        valueFormat: 'duration_minutes',
      },
    ];
    const points: ChartPoint[] = categories.map((label, idx) => ({
      key: `dept-${idx + 1}`,
      label,
      value: factVals[idx] ?? 0,
      secondaryValue: planVals[idx] ?? 0,
    }));
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'chart', valueFormat: 'duration_minutes', points, categories, series },
    };
  }

  const charts: Record<
    string,
    { unit?: string; valueFormat?: WidgetValueFormat; points: ChartPoint[] }
  > = {
    tasks_by_status: {
      points: [
        { key: 'backlog', label: 'Бэклог', value: s(18) },
        { key: 'active', label: 'В работе', value: s(48) },
        { key: 'paused', label: 'На паузе', value: s(9) },
        { key: 'done', label: 'Выполнена', value: s(64) },
      ],
    },
    tasks_by_priority: {
      points: [
        { key: 'low', label: 'Низкий', value: s(14) },
        { key: 'normal', label: 'Обычный', value: s(68) },
        { key: 'high', label: 'Высокий', value: s(22) },
        { key: 'urgent', label: 'Срочный', value: s(6) },
      ],
    },
    projects_by_status: {
      points: [
        { key: 'active', label: 'Активные', value: s(24) },
        { key: 'completed', label: 'Завершённые', value: s(11) },
        { key: 'archived', label: 'В архиве', value: s(3) },
      ],
    },
    projects_by_portfolio: {
      points: [
        { key: 'pf-1', label: 'Жилое строительство', value: s(14) },
        { key: 'pf-2', label: 'Общественные здания', value: s(11) },
        { key: 'pf-3', label: 'Промышленные объекты', value: s(8) },
        { key: 'pf-4', label: 'Инфраструктура', value: s(5) },
      ],
    },
    letters_by_stage: {
      points: [
        { key: 'st-1', label: 'Регистрация', value: s(8) },
        { key: 'st-2', label: 'На резолюции', value: s(14) },
        { key: 'st-3', label: 'На исполнении', value: s(26) },
        { key: 'st-4', label: 'Ответ отправлен', value: s(41) },
      ],
    },
    letters_by_direction: {
      points: [
        { key: 'incoming', label: 'Входящие', value: s(42) },
        { key: 'outgoing', label: 'Исходящие', value: s(29) },
      ],
    },
    files_by_mime_group: {
      unit: 'ГБ',
      points: [
        { key: 'cad', label: 'BIM / CAD (RVT, DWG)', value: 24.4 },
        { key: 'pdf', label: 'Чертежи PDF', value: 12.8 },
        { key: 'images', label: 'Фото и медиа', value: 6.2 },
        { key: 'office', label: 'Документы Office', value: 5.2 },
      ],
    },
    kb_pages_by_status: {
      points: [
        { key: 'published', label: 'Опубликовано', value: 86 },
        { key: 'review', label: 'На проверке', value: 12 },
        { key: 'draft', label: 'Черновики', value: 19 },
      ],
    },
    tasks_completed_trend: {
      points: [
        { key: 'w1', label: '04 ноя', value: s(14) },
        { key: 'w2', label: '11 ноя', value: s(19) },
        { key: 'w3', label: '18 ноя', value: s(16) },
        { key: 'w4', label: '25 ноя', value: s(24) },
        { key: 'w5', label: '02 дек', value: s(22) },
        { key: 'w6', label: '09 дек', value: s(28) },
      ],
    },
    labor_hours_trend: {
      valueFormat: 'duration_minutes',
      points: [
        { key: 'w1', label: '04 ноя', value: s(310 * 60) },
        { key: 'w2', label: '11 ноя', value: s(345 * 60) },
        { key: 'w3', label: '18 ноя', value: s(330 * 60) },
        { key: 'w4', label: '25 ноя', value: s(380 * 60) },
        { key: 'w5', label: '02 дек', value: s(365 * 60) },
        { key: 'w6', label: '09 дек', value: s(410 * 60) },
      ],
    },
  };
  const chosen = charts[query.metric] ?? charts.tasks_completed_trend!;
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      ...(chosen.unit ? { unit: chosen.unit } : {}),
      ...(chosen.valueFormat ? { valueFormat: chosen.valueFormat } : {}),
      points: chosen.points,
      total: chosen.points.reduce((sum, p) => sum + p.value, 0),
    },
  };
}
