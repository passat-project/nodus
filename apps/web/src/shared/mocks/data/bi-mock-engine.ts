import type {
  BiBuilderSchemaResponse,
  ChartPoint,
  ChartSeries,
  DashboardAbsenceItem,
  DrilldownQueryBody,
  DrilldownResponse,
  LeaderboardRow,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

import { demoBirthdays, demoLabor, demoStats } from './home.js';
import { userIds, userRef } from './users.js';

const DEMO_CHANNEL_ID = '00000000-0000-4000-8000-00000000c001';

/** Детерминированный множитель масштаба для рамки `project`/`portfolio` в моках. */
function scopeScale(query: WidgetQueryBody): number {
  if (!('scopeContext' in query) || !query.scopeContext) return 1;
  if (query.scopeContext.kind === 'project') {
    const hash = query.scopeContext.projectId.charCodeAt(query.scopeContext.projectId.length - 1);
    return 0.28 + (hash % 5) * 0.06;
  }
  if (query.scopeContext.kind === 'portfolio') {
    return query.scopeContext.portfolioId ? 0.52 : 1;
  }
  return 1;
}

/** Схема 12 сущностей, атрибутов `cf.*`, показателей `ind.*` и реестров для No-Code конструктора. */
export function buildMockBuilderSchema(): BiBuilderSchemaResponse {
  return {
    entities: [
      {
        entity: 'tasks',
        label: 'Задачи',
        available: true,
        fields: [
          {
            key: 'status',
            label: 'Статус',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'priority',
            label: 'Приоритет',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'departmentId',
            label: 'Отдел',
            valueKind: 'department',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'assigneeId',
            label: 'Исполнитель',
            valueKind: 'user',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'projectId',
            label: 'Проект',
            valueKind: 'project',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'createdAt',
            label: 'Дата создания',
            valueKind: 'date',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'planHours',
            label: 'План (часы)',
            valueKind: 'duration',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'system',
          },
          {
            key: 'spentHours',
            label: 'Факт (часы)',
            valueKind: 'duration',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'system',
          },
          {
            key: 'cf.00000000-0000-4000-8000-00000000cf01',
            label: 'Раздел ПД',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'custom_field',
          },
        ],
      },
      {
        entity: 'time_entries',
        label: 'Трудозатраты',
        available: true,
        fields: [
          {
            key: 'workDate',
            label: 'Дата списания',
            valueKind: 'date',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'userId',
            label: 'Сотрудник',
            valueKind: 'user',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'departmentId',
            label: 'Отдел',
            valueKind: 'department',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'projectId',
            label: 'Проект',
            valueKind: 'project',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'hours',
            label: 'Списано часов',
            valueKind: 'duration',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'system',
          },
          {
            key: 'isOvertime',
            label: 'Переработка',
            valueKind: 'boolean',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'projects',
        label: 'Проекты',
        available: true,
        fields: [
          {
            key: 'projectStatus',
            label: 'Статус проекта',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'portfolioId',
            label: 'Портфель',
            valueKind: 'folder',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'projectTypeId',
            label: 'Тип проекта',
            valueKind: 'type',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'cf.00000000-0000-4000-8000-00000000cf02',
            label: 'Сумма договора (BYN)',
            valueKind: 'money',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'custom_field',
          },
        ],
      },
      {
        entity: 'folders',
        label: 'Папки и комплекты',
        available: true,
        fields: [
          {
            key: 'nodeType',
            label: 'Уровень структуры',
            valueKind: 'type',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'status',
            label: 'Статус комплекта',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'ind.00000000-0000-4000-8000-00000000in01',
            label: 'Готовность комплекта (%)',
            valueKind: 'number',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'indicator',
          },
          {
            key: 'ancestor.stage',
            label: 'Этап проекта',
            valueKind: 'text',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'ancestor',
          },
        ],
      },
      {
        entity: 'registry_rows',
        label: 'Строки реестра',
        available: true,
        fields: [
          {
            key: 'createdAt',
            label: 'Дата записи',
            valueKind: 'date',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'status',
            label: 'Статус',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'letters',
        label: 'Корреспонденция',
        available: true,
        fields: [
          {
            key: 'direction',
            label: 'Направление',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'stageId',
            label: 'Этап согласования',
            valueKind: 'stage',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'registeredAt',
            label: 'Дата регистрации',
            valueKind: 'date',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'transitions',
        label: 'Переходы и SLA',
        available: true,
        fields: [
          {
            key: 'stageName',
            label: 'Этап',
            valueKind: 'stage',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'durationHours',
            label: 'Время в этапе (ч)',
            valueKind: 'duration',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'system',
          },
          {
            key: 'isReturn',
            label: 'Возврат на доработку',
            valueKind: 'boolean',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'users',
        label: 'Сотрудники',
        available: true,
        fields: [
          {
            key: 'departmentId',
            label: 'Отдел',
            valueKind: 'department',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'isRemote',
            label: 'Удалённая работа',
            valueKind: 'boolean',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'absences',
        label: 'Отсутствия',
        available: true,
        fields: [
          {
            key: 'absenceType',
            label: 'Тип отсутствия',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'days',
            label: 'Дней',
            valueKind: 'number',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'counterparties',
        label: 'Контрагенты (CRM)',
        available: true,
        fields: [
          {
            key: 'category',
            label: 'Категория',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'files',
        label: 'Файлы и хранилище',
        available: true,
        fields: [
          {
            key: 'mimeGroup',
            label: 'Тип файла',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
          {
            key: 'sizeMb',
            label: 'Объём (МБ)',
            valueKind: 'number',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'system',
          },
        ],
      },
      {
        entity: 'kb_pages',
        label: 'База знаний',
        available: true,
        fields: [
          {
            key: 'status',
            label: 'Статус статьи',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'system',
          },
        ],
      },
    ],
    registries: [
      {
        id: '00000000-0000-4000-8000-00000000rg01',
        name: 'Реестр замечаний экспертизы',
        fields: [
          {
            key: 'cf.00000000-0000-4000-8000-00000000rf01',
            label: 'Раздел',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'custom_field',
          },
          {
            key: 'cf.00000000-0000-4000-8000-00000000rf02',
            label: 'Статус устранения',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'custom_field',
          },
        ],
      },
      {
        id: '00000000-0000-4000-8000-00000000rg02',
        name: 'Реестр выданных актов',
        fields: [
          {
            key: 'cf.00000000-0000-4000-8000-00000000rf03',
            label: 'Этап',
            valueKind: 'enum',
            groupable: true,
            aggregatable: false,
            filterable: true,
            group: 'custom_field',
          },
          {
            key: 'cf.00000000-0000-4000-8000-00000000rf04',
            label: 'Сумма (BYN)',
            valueKind: 'money',
            groupable: false,
            aggregatable: true,
            filterable: true,
            group: 'custom_field',
          },
        ],
      },
    ],
  };
}

/** Вычисляет реалистичный BI-результат виджета для MSW мок-мира (Главная и Отчёты). */
export function buildMockWidgetResult(query: WidgetQueryBody): WidgetQueryResult {
  const generatedAt = new Date().toISOString();
  const scale = scopeScale(query);
  const s = (n: number) => Math.max(1, Math.round(n * scale));

  if (query.kind === 'birthdays') {
    return {
      status: demoBirthdays.length > 0 ? 'ok' : 'empty',
      generatedAt,
      data: { kind: 'birthdays', items: demoBirthdays.slice(0, query.limit) },
    };
  }
  if (query.kind === 'absences_today') {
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
  if (query.kind === 'news_feed') {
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

  if (query.kind === 'pivot') {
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

  if (query.kind === 'table') {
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

  if (query.kind === 'kpi') {
    const kpiMap: Record<
      string,
      { value: number; prev: number | null; unit?: string; spark?: number[] }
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
        value: s(1420),
        prev: s(1280),
        unit: 'ч',
        spark: [1080, 1140, 1210, 1290, 1360, 1420],
      },
      tasks_plan_hours_total: {
        value: s(1560),
        prev: s(1480),
        unit: 'ч',
        spark: [1300, 1380, 1420, 1490, 1520, 1560],
      },
      folders_issued_ratio: {
        value: 78.4,
        prev: 71.2,
        unit: '%',
        spark: [58, 63, 67, 71, 75, 78.4],
      },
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
        value: s(184),
        prev: s(162),
        unit: 'ч',
        spark: [130, 145, 155, 168, 176, 184],
      },
      tasks_avg_stage_hours: {
        value: 18.6,
        prev: 21.4,
        unit: 'ч',
        spark: [24, 23, 22, 20, 19.5, 18.6],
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
        unit: item.unit,
        previousValue: item.prev,
        deltaPercent: delta,
        sparkline: query.showSparkline ? item.spark : undefined,
      },
    };
  }

  if (query.kind === 'leaderboard') {
    const rows: LeaderboardRow[] =
      query.metric === 'overtime_by_user' || query.metric === 'labor_by_user'
        ? demoLabor.topOvertime.slice(0, query.limit).map((e) => ({
            id: e.user.id,
            label: e.user.displayName,
            value: Math.round(e.hours * scale * 10) / 10,
            unit: 'ч',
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
    return { status: 'ok', generatedAt, data: { kind: 'leaderboard', rows } };
  }

  // `chart` — включая многосерийные (`labor_plan_vs_fact`, `department_load_vs_norm`), тренды и распределения.
  if (query.metric === 'labor_plan_vs_fact' || query.metric === 'department_load_vs_norm') {
    const categories = ['Архитектура', 'Конструкции', 'ОВ и ВК', 'Электрика', 'Генплан'];
    const planVals = [420, 510, 360, 290, 220].map(s);
    const factVals = [395, 548, 330, 275, 245].map(s);
    const series: ChartSeries[] = [
      { key: 'plan', label: 'План (ч)', values: planVals, tone: 'chart-1', renderAs: 'bar' },
      { key: 'fact', label: 'Факт (ч)', values: factVals, tone: 'chart-2', renderAs: 'bar' },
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
      data: { kind: 'chart', unit: 'ч', points, categories, series },
    };
  }

  const charts: Record<string, { unit?: string; points: ChartPoint[] }> = {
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
      unit: 'ч',
      points: [
        { key: 'w1', label: '04 ноя', value: s(310) },
        { key: 'w2', label: '11 ноя', value: s(345) },
        { key: 'w3', label: '18 ноя', value: s(330) },
        { key: 'w4', label: '25 ноя', value: s(380) },
        { key: 'w5', label: '02 дек', value: s(365) },
        { key: 'w6', label: '09 дек', value: s(410) },
      ],
    },
  };
  const chosen = charts[query.metric] ?? charts.tasks_completed_trend!;
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      unit: chosen.unit,
      points: chosen.points,
      total: chosen.points.reduce((sum, p) => sum + p.value, 0),
    },
  };
}

/** Генерирует список записей для Drill-down панели «Показать записи». */
export function buildMockDrilldown(body: DrilldownQueryBody): DrilldownResponse {
  const bucketSuffix = body.bucketKey ? ` (${body.bucketKey})` : '';
  const items: DrilldownResponse['items'] = [
    {
      id: '00000000-0000-4000-8000-00000000d001',
      entityKind: 'task',
      title: 'Выпуск рабочей документации КЖ-2.1',
      subtitle: 'ЖК «Северный берег» · М. Климович',
      badge: 'В работе',
      meta: 'План 24 ч · Факт 18.5 ч',
      route: '/tasks',
    },
    {
      id: '00000000-0000-4000-8000-00000000d002',
      entityKind: 'task',
      title: 'Снятие замечаний Госстройэкспертизы (ОВ)',
      subtitle: 'Бизнес-центр на пр. Победителей · А. Клевантович',
      badge: 'Срочно',
      meta: 'Срок: 14.12.2026',
      route: '/tasks',
    },
    {
      id: '00000000-0000-4000-8000-00000000d003',
      entityKind: 'letter',
      title: 'Вх. № 412/26 — Технические условия на водоснабжение',
      subtitle: 'УКС Мингорисполкома',
      badge: 'На резолюции',
      meta: 'Рег. 10.12.2026',
      route: '/correspondence',
    },
    {
      id: '00000000-0000-4000-8000-00000000d004',
      entityKind: 'project',
      title: 'Школа на 1020 мест, мкр. Лошица',
      subtitle: 'Портфель: Общественные здания',
      badge: 'Активный',
      meta: 'Готовность 78%',
      route: '/projects',
    },
    {
      id: '00000000-0000-4000-8000-00000000d005',
      entityKind: 'task',
      title: 'Расчёт инсоляции и КЕО корпус 4',
      subtitle: 'ЖК «Северный берег» · С. Маторин',
      badge: 'Выполнена',
      meta: 'Факт 12 ч',
      route: '/tasks',
    },
  ];
  return {
    title: `Записи показателя${bucketSuffix}`,
    total: 8,
    items: items.slice(0, body.limit),
  };
}
