import {
  DASHBOARD_METRIC_CATALOG,
  ErrorCode,
  Permission,
  defaultHomeDashboardDocument,
  drilldownQueryBodySchema,
  normalizeDashboardDocument,
  saveDashboardBodySchema,
  widgetQueryBodySchema,
  type DashboardResponse,
  type DashboardSourcesResponse,
  type HomeSummary,
  type WidgetQueryResult,
} from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { useAuthStore } from '../../../../shared/auth-store.js';
import {
  buildMockBuilderSchema,
  buildMockDrilldown,
  buildMockWidgetResult,
} from '../../../../shared/mocks/data/bi-mock-engine.js';
import { demoBirthdays, demoLabor, demoStats } from '../../../../shared/mocks/data/home.js';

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

/** MSW-хендлеры модуля «Главная» (v2-дашборд, BI-виджеты, Drill-down, медиа, экспорт). */
export const homeHandlers = (calendarToday: (showBookings?: boolean) => WidgetQueryResult) => [
  http.get('/api/v1/home/summary', () => {
    const body: HomeSummary = {
      stats: demoStats,
      birthdays: demoBirthdays,
      labor: demoLabor,
    };
    return HttpResponse.json(body);
  }),

  http.get('/api/v1/home/dashboard', () => HttpResponse.json(mockState)),
  http.get('/api/v1/home/builder/schema', () => HttpResponse.json(buildMockBuilderSchema())),

  http.get('/api/v1/home/sources', () => {
    const body: DashboardSourcesResponse = {
      enabledSources: [
        'tasks',
        'projects',
        'correspondence',
        'directory',
        'absences',
        'calendar',
        'chat',
        'registries',
        'workflows',
        'crm',
        'files',
        'kb',
      ],
      metrics: [...DASHBOARD_METRIC_CATALOG],
      openChannels: [{ id: DEMO_CHANNEL_ID, title: 'Новости компании', memberCount: 48 }],
    };
    return HttpResponse.json(body);
  }),

  http.post('/api/v1/home/widgets/query', async ({ request }) => {
    const parsed = widgetQueryBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректный запрос виджета' },
        { status: 400 },
      );
    }
    return HttpResponse.json(
      parsed.data.kind === 'calendar_today'
        ? calendarToday(parsed.data.showResourceBookings)
        : buildMockWidgetResult(parsed.data),
    );
  }),

  http.post('/api/v1/home/widgets/drilldown', async ({ request }) => {
    const parsed = drilldownQueryBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректный drill-down запрос' },
        { status: 400 },
      );
    }
    return HttpResponse.json(buildMockDrilldown(parsed.data));
  }),

  http.post('/api/v1/home/media', async () => {
    if (!hasHomeManage()) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Нет права на настройку Главной' },
        { status: 403 },
      );
    }
    const fileId = crypto.randomUUID();
    return HttpResponse.json({
      fileId,
      url: `data:image/svg+xml;utf8,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="100%" height="100%" fill="#1e293b"/><text x="50%" y="50%" fill="#e2e8f0" font-family="sans-serif" font-size="28" text-anchor="middle" dominant-baseline="middle">Загруженное фото (Nodus)</text></svg>',
      )}`,
    });
  }),

  http.post('/api/v1/home/dashboard/export.xlsx', () => {
    const mockBytes = new Uint8Array([80, 75, 3, 4, 0, 0, 0, 0]);
    return new HttpResponse(mockBytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': "attachment; filename*=UTF-8''nodus-home.xlsx",
      },
    });
  }),

  http.put('/api/v1/home/dashboard', async ({ request }) => {
    if (!hasHomeManage()) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Нет права на настройку Главной' },
        { status: 403 },
      );
    }
    const parsed = saveDashboardBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Некорректный документ дашборда' },
        { status: 400 },
      );
    }
    if (parsed.data.expectedRevision !== mockState.revision) {
      return HttpResponse.json(
        {
          code: ErrorCode.HOME_DASHBOARD_REVISION_CONFLICT,
          message: 'Главную успел обновить другой администратор',
        },
        { status: 409 },
      );
    }
    mockState = {
      ...mockState,
      revision: mockState.revision + 1,
      isDefault: false,
      updatedAt: new Date().toISOString(),
      document: normalizeDashboardDocument(parsed.data.document),
    };
    return HttpResponse.json(mockState);
  }),

  http.post('/api/v1/home/dashboard/reset', () => {
    if (!hasHomeManage()) {
      return HttpResponse.json(
        { code: ErrorCode.FORBIDDEN, message: 'Нет права на настройку Главной' },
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
];
