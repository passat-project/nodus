import { http, HttpResponse } from 'msw';
import {
  ADMIN_MODE_TTL_SECONDS,
  changePasswordSchema,
  enableAdminModeSchema,
  ErrorCode,
  loginSchema,
  Permission,
  updateUserPreferencesBodySchema,
  type SessionInfo,
  type UiPreferences,
} from '@nodus/contracts';

import { runtimeUserByEmail } from '../../../../shared/mocks/data/runtime-users.js';

import {
  demoActorFor,
  mockSessionEmail,
  rememberMockLogin,
  resetMockLogin,
} from '../../../../shared/mocks/mock-actor.js';

const tokens = { accessToken: 'mock-access-token', expiresIn: 900 };
const COOKIE = 'nodus_refresh';
/** Флаг доступности системной почты в MSW (#1486). */
let mockPasswordResetByEmail = true;

/** Переключатель доступности системной почты для тестов мок-мира (#1486). */
export function setMockPasswordResetByEmail(enabled: boolean): void {
  mockPasswordResetByEmail = enabled;
}
/** Личные настройки демо-сессии (#745): живут в памяти воркера; logout
 *  сбрасывает, чтобы демо-вход начинался с чистого листа. */
let mockPreferences: UiPreferences = {};
let mockPreferencesUpdatedAt = new Date(0).toISOString();
/** Срок активного демо-режима администратора (#2018); сбрасывается при logout. */
let mockAdminModeUntil: string | null = null;

/** Демо-список активных сессий для окна «Безопасность» (#2060). */
function defaultMockSessions(): SessionInfo[] {
  const now = Date.now();
  const expiresAt = new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString();
  return [
    {
      id: '00000000-0000-4000-8000-000000000101',
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      ip: '10.0.10.24',
      createdAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      expiresAt,
      current: true,
    },
    {
      id: '00000000-0000-4000-8000-000000000102',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
      ip: '10.0.10.55',
      createdAt: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
      expiresAt,
      current: false,
    },
  ];
}

let mockSessions: SessionInfo[] = defaultMockSessions();

/** Сброс демо-состояния режима администратора и сессий для изоляции unit-тестов (#2018, #2060). */
export function resetMockAdminMode(): void {
  mockAdminModeUntil = null;
  mockSessions = defaultMockSessions();
}

function isDead(request: Request): boolean {
  return request.headers.get('cookie')?.includes(`${COOKIE}=dead`) ?? false;
}

/**
 * MSW-слой auth (ADR-0001): демо-сессия любыми данными; logout убивает сессию
 * cookie-меткой, чтобы в демо работали «Выйти» и экран входа. Тела мутаций
 * валидируются zod-схемами contracts (мок ≠ контракту = баг; refresh/logout —
 * без тела, валидировать нечего).
 *
 * С #432 (Р14) вход по e-mail демо-сотрудника (`user1…user10@passatproekt.by`)
 * выбирает актёра моков: `/auth/me` и хендлеры отвечают от его имени, права —
 * из демо-ролей. Пароль в демо любой.
 */
export const authHandlers = [
  http.get('/api/v1/auth/capabilities', () =>
    HttpResponse.json({ passwordResetByEmail: mockPasswordResetByEmail }),
  ),

  http.post('/api/v1/auth/login', async ({ request }) => {
    const parsed = loginSchema.safeParse(await request.json());
    if (!parsed.success)
      return HttpResponse.json(
        { code: 'VALIDATION_FAILED', message: 'Invalid credentials shape' },
        { status: 400 },
      );
    const runtime = runtimeUserByEmail(parsed.data.email);
    if (runtime?.status === 'invited') {
      return HttpResponse.json(
        {
          code: ErrorCode.AUTH_ACCOUNT_NOT_ACTIVATED,
          message: 'Account is not activated',
        },
        { status: 403 },
      );
    }
    rememberMockLogin(parsed.data.email);
    return HttpResponse.json(
      { ...tokens, userId: demoActorFor(parsed.data.email).id },
      { headers: { 'Set-Cookie': `${COOKIE}=alive; Path=/` } },
    );
  }),

  http.post('/api/v1/auth/refresh', ({ request }) =>
    isDead(request)
      ? HttpResponse.json(
          { code: 'AUTH_SESSION_INVALID', message: 'Session invalid' },
          { status: 401 },
        )
      : HttpResponse.json(
          { ...tokens, userId: demoActorFor(mockSessionEmail()).id },
          { headers: { 'Set-Cookie': `${COOKIE}=alive; Path=/` } },
        ),
  ),

  http.get('/api/v1/auth/me', ({ request }) => {
    if (isDead(request)) {
      return HttpResponse.json(
        { code: 'UNAUTHENTICATED', message: 'Unauthenticated' },
        { status: 401 },
      );
    }
    const actor = demoActorFor(mockSessionEmail());
    const hasAdmin = actor.permissions.includes(Permission.CORE_ADMIN);
    return HttpResponse.json({
      ...actor,
      canElevateAdmin: hasAdmin,
      adminModeUntil: hasAdmin ? mockAdminModeUntil : null,
      adminSupervision: false,
    });
  }),

  http.post('/api/v1/auth/admin-mode/enable', async ({ request }) => {
    if (isDead(request)) {
      return HttpResponse.json(
        { code: ErrorCode.AUTH_SESSION_INVALID, message: 'Session invalid' },
        { status: 401 },
      );
    }
    const parsed = enableAdminModeSchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid password payload' },
        { status: 400 },
      );
    }
    const actor = demoActorFor(mockSessionEmail());
    if (!actor.permissions.includes(Permission.CORE_ADMIN)) {
      return HttpResponse.json(
        { code: ErrorCode.AUTH_ADMIN_MODE_FORBIDDEN, message: 'Not an administrator' },
        { status: 403 },
      );
    }
    if (parsed.data.password === 'wrong') {
      return HttpResponse.json(
        { code: ErrorCode.AUTH_INVALID_CREDENTIALS, message: 'Invalid password' },
        { status: 401 },
      );
    }
    mockAdminModeUntil = new Date(Date.now() + ADMIN_MODE_TTL_SECONDS * 1000).toISOString();
    return HttpResponse.json({
      accessToken: 'mock-admin-access-token',
      expiresIn: tokens.expiresIn,
      userId: actor.id,
      adminModeUntil: mockAdminModeUntil,
      adminSupervision: false,
    });
  }),

  http.post('/api/v1/auth/admin-mode/disable', ({ request }) => {
    if (isDead(request)) {
      return HttpResponse.json(
        { code: ErrorCode.AUTH_SESSION_INVALID, message: 'Session invalid' },
        { status: 401 },
      );
    }
    const actor = demoActorFor(mockSessionEmail());
    mockAdminModeUntil = null;
    return HttpResponse.json({
      accessToken: tokens.accessToken,
      expiresIn: tokens.expiresIn,
      userId: actor.id,
      adminModeUntil: null,
      adminSupervision: false,
    });
  }),

  http.get('/api/v1/auth/sessions', ({ request }) => {
    if (isDead(request)) {
      return HttpResponse.json(
        { code: ErrorCode.UNAUTHENTICATED, message: 'Unauthenticated' },
        { status: 401 },
      );
    }
    return HttpResponse.json(mockSessions);
  }),

  http.delete('/api/v1/auth/sessions/:id', ({ request, params }) => {
    if (isDead(request)) {
      return HttpResponse.json(
        { code: ErrorCode.UNAUTHENTICATED, message: 'Unauthenticated' },
        { status: 401 },
      );
    }
    const id = String(params.id);
    const target = mockSessions.find((session) => session.id === id);
    if (!target) {
      return HttpResponse.json(
        { code: ErrorCode.NOT_FOUND, message: 'Session not found' },
        { status: 404 },
      );
    }
    if (target.current) {
      return HttpResponse.json(
        { code: ErrorCode.CONFLICT, message: 'Use logout to end the current session' },
        { status: 409 },
      );
    }
    mockSessions = mockSessions.filter((session) => session.id !== id);
    return new HttpResponse(null, { status: 204 });
  }),

  http.post('/api/v1/auth/change-password', async ({ request }) => {
    if (isDead(request)) {
      return HttpResponse.json(
        { code: ErrorCode.UNAUTHENTICATED, message: 'Unauthenticated' },
        { status: 401 },
      );
    }
    const parsed = changePasswordSchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid password payload' },
        { status: 400 },
      );
    }
    if (parsed.data.oldPassword === 'wrong') {
      return HttpResponse.json(
        { code: ErrorCode.AUTH_INVALID_CREDENTIALS, message: 'Invalid password' },
        { status: 401 },
      );
    }
    mockAdminModeUntil = null;
    mockSessions = mockSessions.filter((session) => session.current);
    return new HttpResponse(null, { status: 204 });
  }),

  http.post('/api/v1/auth/logout', () => {
    resetMockLogin();
    mockAdminModeUntil = null;
    mockSessions = defaultMockSessions();
    mockPreferences = {};
    mockPreferencesUpdatedAt = new Date(0).toISOString();
    return new HttpResponse(null, {
      status: 204,
      headers: { 'Set-Cookie': `${COOKIE}=dead; Path=/` },
    });
  }),

  http.get('/api/v1/me/preferences', () =>
    HttpResponse.json({ preferences: mockPreferences, updatedAt: mockPreferencesUpdatedAt }),
  ),

  http.put('/api/v1/me/preferences', async ({ request }) => {
    const parsed = updateUserPreferencesBodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return HttpResponse.json(
        { code: 'VALIDATION_FAILED', message: 'Invalid preferences shape' },
        { status: 400 },
      );
    }
    mockPreferences = parsed.data.preferences;
    mockPreferencesUpdatedAt = new Date().toISOString();
    return HttpResponse.json({ preferences: mockPreferences, updatedAt: mockPreferencesUpdatedAt });
  }),
];
