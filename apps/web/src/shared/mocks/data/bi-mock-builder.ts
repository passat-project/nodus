import type { DashboardAbsenceItem, WidgetQueryBody, WidgetQueryResult } from '@nodus/contracts';

import { demoBirthdays } from './home.js';
import { userIds, userRef } from './users.js';

const DEMO_CHANNEL_ID = '00000000-0000-4000-8000-00000000c001';

/** Генерирует мок-результат для виджета дней рождения. */
export function buildMockBirthdaysResult(
  query: Extract<WidgetQueryBody, { kind: 'birthdays' }>,
  generatedAt: string,
): WidgetQueryResult {
  return {
    status: demoBirthdays.length > 0 ? 'ok' : 'empty',
    generatedAt,
    data: { kind: 'birthdays', items: demoBirthdays.slice(0, query.limit) },
  };
}

/** Генерирует мок-результат для виджета отсутствующих сотрудников на сегодня. */
export function buildMockAbsencesTodayResult(
  query: Extract<WidgetQueryBody, { kind: 'absences_today' }>,
  generatedAt: string,
): WidgetQueryResult {
  const today = new Date().toISOString().slice(0, 10);
  const items: DashboardAbsenceItem[] = [
    {
      user: userRef(userIds.klevantovich),
      type: 'vacation',
      startDate: today,
      endDate: today,
      isCurrent: true,
    },
    {
      user: userRef(userIds.matorin),
      type: 'business_trip',
      startDate: today,
      endDate: today,
      isCurrent: true,
    },
  ];
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'absences_today',
      todayCount: items.length,
      items: items.slice(0, query.limit),
    },
  };
}

/** Генерирует мок-результат для виджета ленты новостей компании. */
export function buildMockNewsFeedResult(
  query: Extract<WidgetQueryBody, { kind: 'news_feed' }>,
  generatedAt: string,
): WidgetQueryResult {
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'news_feed',
      channelId: query.channelId ?? DEMO_CHANNEL_ID,
      channelTitle: 'Новости компании',
      items: [
        {
          id: '00000000-0000-4000-8000-00000000m001',
          seq: 12,
          text: 'Запущен новый раздел «Отчёты» с конструктором графиков, сводными таблицами, Drill-down и экспортом в Excel.',
          author: userRef(userIds.klimovich),
          createdAt: generatedAt,
          attachmentCount: 0,
        },
        {
          id: '00000000-0000-4000-8000-00000000m002',
          seq: 11,
          text: 'Напоминание ГИПам: закрытие трудозатрат за месяц — до пятницы 17:00.',
          author: userRef(userIds.klevantovich),
          createdAt: generatedAt,
          attachmentCount: 1,
        },
      ].slice(0, query.limit),
    },
  };
}

/** Генерирует мок-результат для сводной таблицы (`pivot`). */
export function buildMockPivotResult(scale: number, generatedAt: string): WidgetQueryResult {
  const rowLabels = [
    'Архитектурный отдел',
    'Конструкторский отдел',
    'Отдел ОВ и ВК',
    'Электротехнический',
  ];
  const colLabels = ['В работе', 'На проверке', 'Выполнено', 'Просрочено'];
  const base = [
    [18, 6, 34, 2],
    [24, 9, 41, 3],
    [14, 5, 29, 1],
    [11, 4, 22, 1],
  ];
  const cells = base.map((row) => row.map((v) => Math.max(0, Math.round(v * scale))));
  const rowTotals = cells.map((row) => row.reduce((a, b) => a + b, 0));
  const colTotals = colLabels.map((_, c) => cells.reduce((sum, r) => sum + (r[c] ?? 0), 0));
  const grandTotal = rowTotals.reduce((a, b) => a + b, 0);
  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'pivot', rowLabels, colLabels, cells, rowTotals, colTotals, grandTotal },
  };
}

/** Генерирует мок-результат для табличного виджета (`table`). */
export function buildMockTableResult(
  query: Extract<WidgetQueryBody, { kind: 'table' }>,
  scale: number,
  generatedAt: string,
): WidgetQueryResult {
  const s = (n: number) => Math.max(1, Math.round(n * scale));
  const columns = [
    { key: 'title', label: 'Название' },
    { key: 'status', label: 'Статус' },
    { key: 'assignee', label: 'Ответственный' },
    { key: 'dueDate', label: 'Срок' },
  ];
  const rows = [
    {
      id: '00000000-0000-4000-8000-00000000t001',
      entityKind: 'task' as const,
      route: '/tasks',
      cells: {
        title: 'Раздел КЖ: расчёт плиты перекрытия +3.600',
        status: 'В работе',
        assignee: 'М. Климович',
        dueDate: '15.12.2026',
      },
    },
    {
      id: '00000000-0000-4000-8000-00000000t002',
      entityKind: 'task' as const,
      route: '/tasks',
      cells: {
        title: 'Снятие замечаний Госстройэкспертизы №14',
        status: 'Просрочена',
        assignee: 'А. Клевантович',
        dueDate: '11.12.2026',
      },
    },
    {
      id: '00000000-0000-4000-8000-00000000t003',
      entityKind: 'task' as const,
      route: '/tasks',
      cells: {
        title: 'Согласование трассы НВК с заказчиком',
        status: 'В работе',
        assignee: 'С. Маторин',
        dueDate: '18.12.2026',
      },
    },
    {
      id: '00000000-0000-4000-8000-00000000t004',
      entityKind: 'task' as const,
      route: '/tasks',
      cells: {
        title: 'Выпуск комплекта АР стадия С',
        status: 'Выполнена',
        assignee: 'М. Климович',
        dueDate: '10.12.2026',
      },
    },
    {
      id: '00000000-0000-4000-8000-00000000t005',
      entityKind: 'task' as const,
      route: '/tasks',
      cells: {
        title: 'Проверка сметной документации ССР',
        status: 'На проверке',
        assignee: 'А. Клевантович',
        dueDate: '20.12.2026',
      },
    },
  ].slice(0, query.limit);
  return {
    status: 'ok',
    generatedAt,
    data: { kind: 'table', columns, rows, total: s(42) },
  };
}
