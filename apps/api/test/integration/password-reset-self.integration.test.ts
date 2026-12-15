import 'reflect-metadata';
import fastifyCookie, { type FastifyCookieOptions } from '@fastify/cookie';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyPluginCallback } from 'fastify';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, ErrorCode } from '@nodus/contracts';

import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import {
  SYSTEM_MAILER,
  type SystemMailer,
  type SystemMailMessage,
} from '../../src/core/ports/system-mailer.port.js';
import { REDIS_CLIENT } from '../../src/core/redis/redis.module.js';
import { InvitationAcceptService } from '../../src/modules/directory/invitation-accept.service.js';
import { PasswordResetRequestService } from '../../src/modules/directory/password-reset-request.service.js';
import { ensureTestDatabase } from './test-db.js';

/**
 * Интеграционная проверка самостоятельного сброса пароля («Забыли пароль?», #1486)
 * и системной почты (#991) на живых PostgreSQL + Redis:
 * - capabilities + анти-enumeration (active / invited / deactivated / unknown);
 * - сохранение активных сессий при запросе и отзыв при принятии ссылки;
 * - двухуровневый троттлинг (IP → 429, email cooldown + гонка);
 * - отсутствие сырого токена в БД, events, audit_logs и Redis;
 * - письмо-подтверждение `password_changed` после смены пароля (В1).
 */

const ADMIN = {
  email: 'admin@nodus.by',
  password: process.env.SEED_ADMIN_PASSWORD ?? 'test-admin-password',
};
const INITIAL_PASSWORD = 'Self-Reset-Init-1!';
const NEW_PASSWORD = 'Self-Reset-Next-2!';

describe('самостоятельный сброс пароля «Забыли пароль?» (integration, #991, #1486)', () => {
  let app: NestFastifyApplication;
  let baseUrl: string;
  let prisma: PrismaService;
  let redis: Redis;
  let dispatcher: EventDispatcher;
  let resetRequestService: PasswordResetRequestService;
  let acceptService: InvitationAcceptService;
  let systemMailer: SystemMailer;
  let sentMessages: SystemMailMessage[] = [];
  let adminToken: string;
  let positionId: string;
  let departmentId: string;
  const prevSystemMailMode = process.env.SYSTEM_MAIL_MODE;
  const prevAppPublicUrl = process.env.APP_PUBLIC_URL;

  async function adminApi(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        authorization: `Bearer ${adminToken}`,
        ...(init.method && init.method !== 'GET' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
        ...(init.headers ?? {}),
      },
    });
  }

  async function inviteAndActivate(email: string): Promise<{ id: string }> {
    const inv = await adminApi('/directory/invitations', {
      method: 'POST',
      body: JSON.stringify({
        email,
        lastName: 'Сотрудник',
        firstName: 'Тестовый',
        middleName: null,
        positionId,
        departmentId,
      }),
    });
    expect(inv.status).toBe(201);
    const created = (await inv.json()) as {
      id: string;
      token: string;
      mailDelivery: { status: string };
    };
    expect(created.mailDelivery.status).toBe('stub');

    const acc = await fetch(`${baseUrl}/invitations/${created.token}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: INITIAL_PASSWORD }),
    });
    expect(acc.status).toBe(200);
    return { id: created.id };
  }

  async function clearThrottleKeys(): Promise<void> {
    const keys = await redis.keys('nodus:dir:pwd_reset_*');
    if (keys.length > 0) await redis.del(...keys);
  }

  beforeAll(async () => {
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;
    process.env.SYSTEM_MAIL_MODE = 'stub';
    process.env.APP_PUBLIC_URL = 'http://localhost:4173';

    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
      logger: false,
    });
    await app.register(fastifyCookie as FastifyPluginCallback<FastifyCookieOptions>);
    app.setGlobalPrefix('api/v1');
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
    prisma = app.get(PrismaService);
    redis = app.get<Redis>(REDIS_CLIENT);
    dispatcher = app.get(EventDispatcher);
    resetRequestService = app.get(PasswordResetRequestService);
    acceptService = app.get(InvitationAcceptService);
    systemMailer = app.get<SystemMailer>(SYSTEM_MAILER);

    const origSend = systemMailer.send.bind(systemMailer);
    vi.spyOn(systemMailer, 'send').mockImplementation(async (msg) => {
      sentMessages.push(msg);
      return origSend(msg);
    });

    await prisma.fieldDefinition.deleteMany({ where: { requiredOnInvite: true } });

    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ADMIN),
    });
    expect(login.ok).toBe(true);
    adminToken = ((await login.json()) as { accessToken: string }).accessToken;

    const positions = (await (await adminApi('/directory/positions?kind=management')).json()) as {
      id: string;
    }[];
    const departments = (await (
      await adminApi('/directory/departments/tree?kind=management')
    ).json()) as { id: string }[];
    positionId = positions[0]!.id;
    departmentId = departments[0]!.id;
  }, 120_000);

  beforeEach(async () => {
    sentMessages = [];
    await clearThrottleKeys();
  });

  afterAll(async () => {
    await clearThrottleKeys().catch(() => undefined);
    if (prevSystemMailMode === undefined) delete process.env.SYSTEM_MAIL_MODE;
    else process.env.SYSTEM_MAIL_MODE = prevSystemMailMode;
    if (prevAppPublicUrl === undefined) delete process.env.APP_PUBLIC_URL;
    else process.env.APP_PUBLIC_URL = prevAppPublicUrl;
    await app?.close();
  });

  it('GET /auth/capabilities возвращает passwordResetByEmail: true при активном stub', async () => {
    const res = await fetch(`${baseUrl}/auth/capabilities`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ passwordResetByEmail: true });
  });

  it('активный сотрудник: запрос НЕ гасит сессии, шлёт 1ч ссылку без утечки токена, accept гасит сессию и шлёт подтверждение (В1)', async () => {
    const email = `self-reset-${crypto.randomUUID().slice(0, 8)}@nodus.by`;
    const { id: userId } = await inviteAndActivate(email);
    sentMessages = [];

    // 1. Входим сотрудником и убеждаемся, что сессия активна.
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: INITIAL_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    const refreshCookie = setCookie.split(';')[0] ?? '';

    // 2. Запрашиваем самостоятельный сброс пароля.
    const reqRes = await fetch(`${baseUrl}/password-resets/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    expect(reqRes.status).toBe(200);
    expect(await reqRes.json()).toEqual({ accepted: true });

    await resetRequestService.flushPendingDeliveries();
    await dispatcher.dispatchPending();

    // 3. Активная сессия и access-токен НЕ разорваны (защита от DoS!).
    const meBeforeAccept = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(meBeforeAccept.status).toBe(200);
    const activeSessionsBefore = await prisma.session.count({
      where: { userId, revokedAt: null },
    });
    expect(activeSessionsBefore).toBeGreaterThanOrEqual(1);

    // 4. Извлекаем ссылку из отправленного письма и проверяем 1-часовой токен (`createdBy = null`).
    const resetMail = sentMessages.find((m) => m.kind === 'self_password_reset' && m.to === email);
    expect(resetMail).toBeDefined();
    const match = resetMail!.text.match(/http:\/\/localhost:4173\/reset\/([A-Za-z0-9_-]+)/);
    expect(match).not.toBeNull();
    const rawToken = match![1]!;

    const dbToken = await prisma.userToken.findFirst({
      where: { userId, kind: 'reset', usedAt: null, revokedAt: null },
    });
    expect(dbToken).not.toBeNull();
    expect(dbToken!.createdBy).toBeNull();
    const ttlMs = dbToken!.expiresAt.getTime() - dbToken!.createdAt.getTime();
    expect(ttlMs).toBeGreaterThan(55 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(61 * 60 * 1000);

    // 5. Сырой токен НЕ попал в events, audit_logs и ключи Redis (ADR-0054 §8).
    const safeJson = (value: unknown): string =>
      JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));

    const events = await prisma.event.findMany({
      where: { aggregateId: userId, type: DIRECTORY_EVENTS.USER_PASSWORD_RESET_REQUESTED },
    });
    expect(events.length).toBe(1);
    expect(safeJson(events)).not.toContain(rawToken);

    const audits = await prisma.auditLog.findMany({
      where: { entityId: userId, action: 'directory.user.password_reset_requested' },
    });
    expect(audits.length).toBe(1);
    expect(audits[0]!.actorId).toBeNull();
    expect(safeJson(audits)).not.toContain(rawToken);

    const redisKeys = await redis.keys('*');
    expect(redisKeys.join(' ')).not.toContain(rawToken);

    // 6. Принимаем ссылку сброса пароля — старые сессии гасятся, уходит письмо password_changed (В1).
    sentMessages = [];
    const acceptRes = await fetch(`${baseUrl}/password-resets/${rawToken}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: NEW_PASSWORD }),
    });
    expect(acceptRes.status).toBe(200);

    await acceptService.flushPendingDeliveries();
    await dispatcher.dispatchPending();

    // Старый refresh-cookie больше не работает.
    const refreshAfter = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { cookie: refreshCookie },
    });
    expect(refreshAfter.status).toBe(401);

    // Письмо-подтверждение смены пароля отправлено (без пароля и без токена).
    const changedMail = sentMessages.find((m) => m.kind === 'password_changed' && m.to === email);
    expect(changedMail).toBeDefined();
    expect(changedMail!.text).not.toContain(NEW_PASSWORD);
    expect(changedMail!.text).not.toContain(rawToken);

    // Вход с новым паролем успешен.
    const newLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: NEW_PASSWORD }),
    });
    expect(newLogin.status).toBe(200);
  });

  it('анти-enumeration: несуществующий, invited и deactivated получают одинаковый 200 OK без писем и токенов', async () => {
    const invitedEmail = `invited-${crypto.randomUUID().slice(0, 8)}@nodus.by`;
    const invRes = await adminApi('/directory/invitations', {
      method: 'POST',
      body: JSON.stringify({
        email: invitedEmail,
        lastName: 'Ждун',
        firstName: 'Иван',
        middleName: null,
        positionId,
        departmentId,
      }),
    });
    expect(invRes.status).toBe(201);

    const deactivatedEmail = `fired-${crypto.randomUUID().slice(0, 8)}@nodus.by`;
    const { id: deactivatedId } = await inviteAndActivate(deactivatedEmail);
    const deactRes = await adminApi(`/directory/users/${deactivatedId}/deactivate`, {
      method: 'POST',
    });
    expect(deactRes.status).toBe(200);

    sentMessages = [];
    for (const email of [
      `unknown-${crypto.randomUUID().slice(0, 8)}@nodus.by`,
      invitedEmail,
      deactivatedEmail,
    ]) {
      const res = await fetch(`${baseUrl}/password-resets/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ accepted: true });
    }

    await resetRequestService.flushPendingDeliveries();
    expect(sentMessages.filter((m) => m.kind === 'self_password_reset')).toHaveLength(0);
    expect(await prisma.userToken.count({ where: { userId: deactivatedId, kind: 'reset' } })).toBe(
      0,
    );
  });

  it('гонка двух параллельных запросов на один email отправляет ровно 1 письмо и оставляет 1 токен; 11-й запрос с IP получает 429', async () => {
    const email = `race-${crypto.randomUUID().slice(0, 8)}@nodus.by`;
    const { id: userId } = await inviteAndActivate(email);
    sentMessages = [];

    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/password-resets/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      }),
      fetch(`${baseUrl}/password-resets/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    await resetRequestService.flushPendingDeliveries();

    expect(sentMessages.filter((m) => m.kind === 'self_password_reset')).toHaveLength(1);
    expect(
      await prisma.userToken.count({
        where: { userId, kind: 'reset', usedAt: null, revokedAt: null },
      }),
    ).toBe(1);

    // Ещё 8 запросов (всего 10 с IP 127.0.0.1) → 200; 11-й → 429 RATE_LIMITED.
    for (let i = 0; i < 8; i++) {
      const r = await fetch(`${baseUrl}/password-resets/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: `flood-${i}@nodus.by` }),
      });
      expect(r.status).toBe(200);
    }
    const blocked = await fetch(`${baseUrl}/password-resets/request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'flood-over@nodus.by' }),
    });
    expect(blocked.status).toBe(429);
    expect((await blocked.json()) as { code: string }).toMatchObject({
      code: ErrorCode.RATE_LIMITED,
    });
  });
});
