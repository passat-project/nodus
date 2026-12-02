import {
  DASHBOARD_METRIC_CATALOG,
  ErrorCode,
  Permission,
  defaultHomeDashboardDocument,
  saveDashboardBodySchema,
  widgetQueryBodySchema,
  type DashboardAbsenceItem,
  type DashboardResponse,
  type DashboardSourcesResponse,
  type HomeSummary,
  type LeaderboardRow,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { demoBirthdays, demoLabor, demoStats } from '../../../../shared/mocks/data/home.js';
import { userIds, userRef } from '../../../../shared/mocks/data/users.js';

let mockState: DashboardResponse = {
  scope: 'home',
  scopeId: 'default',
  revision: 0,
  isDefault: true,
  updatedAt: null,
  document: defaultHomeDashboardDocument(),
};

const DEMO_CHANNEL_ID = '00000000-0000-4000-8000-00000000c001';

/** Сброс мок-состояния дашборда между тестами. */
export function resetMockHomeDashboard(): void {
  mockState = {
    scope: 'home',
    scopeId: 'default',
    revision: 0,
    isDefault: true,
    updatedAt: null,
    document: defaultHomeDashboardDocument(),
  };
}

function hasHomeManage(): boolean {
  const perms = useAuthStore.getState().user?.permissions ?? [];
  return perms.includes(Permission.HOME_MANAGE);
}

function buildMockWidgetResult(query: WidgetQueryBody): WidgetQueryResult {
  const generatedAt = new Date().toISOString();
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
            text: 'Запущен обновлённый корпоративный дашборд Главной с BI-виджетами по проектам, задачам и письмам.',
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
  if (query.kind === 'kpi') {
    const kpiMap: Record<string, { value: number; prev: number | null; unit?: string }> = {
      employees_active: { value: demoStats.employeeCount, prev: null },
      employees_remote: { value: 14, prev: null },
      projects_total: { value: 38, prev: null },
      projects_active: { value: 24, prev: null },
      projects_completed: { value: 6, prev: 4 },
      tasks_total: { value: 312, prev: null },
      tasks_active: { value: 84, prev: null },
      tasks_overdue: { value: 5, prev: null },
      tasks_completed: { value: 67, prev: 54 },
      labor_hours_total: { value: 1420, prev: 1280, unit: 'ч' },
      letters_incoming: { value: 42, prev: 35 },
      letters_outgoing: { value: 29, prev: 24 },
      letters_new_queue: { value: 3, prev: null },
      letters_overdue: { value: 1, prev: null },
      absences_today_count: { value: 2, prev: null },
    };
    const item = kpiMap[query.metric] ?? { value: 0, prev: null };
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
      },
    };
  }
  if (query.kind === 'leaderboard') {
    const rows: LeaderboardRow[] =
      query.metric === 'overtime_by_user' || query.metric === 'labor_by_user'
        ? demoLabor.topOvertime.slice(0, query.limit).map((e) => ({
            id: e.user.id,
            label: e.user.displayName,
            value: e.hours,
            unit: 'ч',
            user: e.user,
          }))
        : [
            {
              id: '00000000-0000-4000-8000-00000000a001',
              label: 'ЖК «Северный берег» — Очередь 2',
              value: 48,
            },
            {
              id: '00000000-0000-4000-8000-00000000a002',
              label: 'Бизнес-центр «Кристалл»',
              value: 35,
            },
            {
              id: '00000000-0000-4000-8000-00000000a003',
              label: 'Реконструкция цеха №4',
              value: 21,
            },
          ].slice(0, query.limit);
    return {
      status: 'ok',
      generatedAt,
      data: { kind: 'leaderboard', unit: rows[0]?.unit, rows },
    };
  }
  // chart
  if (query.metric === 'labor_hours_trend') {
    return {
      status: 'ok',
      generatedAt,
      data: {
        kind: 'chart',
        unit: 'ч',
        points: demoLabor.weeks.map((w) => ({ key: w.label, label: w.label, value: w.hours })),
        total: demoLabor.weeks.reduce((a, b) => a + b.hours, 0),
      },
    };
  }
  return {
    status: 'ok',
    generatedAt,
    data: {
      kind: 'chart',
      points: [
        { key: 'active', label: 'В работе', value: 42 },
        { key: 'done', label: 'На утверждении', value: 14 },
        { key: 'backlog', label: 'Бэклог', value: 19 },
        { key: 'closed', label: 'Завершены', value: 67 },
      ],
      total: 142,
    },
  };
}

/** Мок-хендлеры модуля «Главная» (#100, #1201): строгий паритет с контрактами и RBAC. */
export const homeHandlers = [
  http.get('/api/v1/home/summary', () =>
    HttpResponse.json({
      birthdays: demoBirthdays,
      stats: demoStats,
      labor: demoLabor,
    } satisfies HomeSummary),
  ),
  http.get('/api/v1/home/dashboard', () => HttpResponse.json(mockState)),
  http.put('/api/v1/home/dashboard', async ({ request }) => {
    if (!hasHomeManage()) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Forbidden', traceId: 'mock' },
        { status: 403 },
      );
    }
    const parsed = saveDashboardBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Validation failed', traceId: 'mock' },
        { status: 400 },
      );
    }
    if (parsed.data.expectedRevision !== mockState.revision) {
      return HttpResponse.json(
        {
          code: ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
          message: 'Revision conflict',
          details: { currentRevision: mockState.revision },
          traceId: 'mock',
        },
        { status: 409 },
      );
    }
    mockState = {
      ...mockState,
      revision: mockState.revision + 1,
      isDefault: false,
      updatedAt: new Date().toISOString(),
      document: parsed.data.document,
    };
    return HttpResponse.json(mockState);
  }),
  http.post('/api/v1/home/dashboard/reset', () => {
    if (!hasHomeManage()) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Forbidden', traceId: 'mock' },
        { status: 403 },
      );
    }
    mockState = {
      ...mockState,
      revision: mockState.revision + 1,
      isDefault: true,
      updatedAt: new Date().toISOString(),
      document: defaultHomeDashboardDocument(),
    };
    return HttpResponse.json(mockState);
  }),
  http.get('/api/v1/home/sources', () =>
    HttpResponse.json({
      enabledSources: ['tasks', 'projects', 'correspondence', 'directory', 'absences', 'chat'],
      metrics: [...DASHBOARD_METRIC_CATALOG],
      openChannels: [{ id: DEMO_CHANNEL_ID, title: 'Новости компании', memberCount: 168 }],
    } satisfies DashboardSourcesResponse),
  ),
  http.post('/api/v1/home/widgets/query', async ({ request }) => {
    const parsed = widgetQueryBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Validation failed', traceId: 'mock' },
        { status: 400 },
      );
    }
    return HttpResponse.json(buildMockWidgetResult(parsed.data));
  }),
];
