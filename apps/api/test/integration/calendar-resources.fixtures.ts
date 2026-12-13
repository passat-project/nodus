import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  Permission,
  apiErrorResponseSchema,
  createResourceBookingResponseSchema,
  resourceSchema,
  resourceTypeSchema,
  type ApiErrorResponse,
  type CreateResourceBookingResponse,
  type Resource,
  type ResourceType,
} from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { quiesceOutbox } from './outbox-test-utils.js';

/**
 * Общая фикстура интеграционных тестов ресурсов компании (#470):
 * 4 пользователя (`user`, `aho`, `driver`, `admin`), включённый флаг `calendar`,
 * хелперы создания типов/ресурсов/броней и полная очистка созданных записей в `cleanup()`.
 */
export interface CalendarTestFixture {
  fx: ChatTestFixture<'user' | 'aho' | 'driver' | 'admin'>;
  user: ChatUser;
  aho: ChatUser;
  driver: ChatUser;
  admin: ChatUser;
  /** Создаёт тип ресурса от имени `admin` (ожидает 201) и запоминает для уборки. */
  createType(body: Record<string, unknown>): Promise<ResourceType>;
  /** Создаёт ресурс от имени указанного актёра (ожидает 201) и запоминает для уборки. */
  createResource(actor: ChatUser, body: Record<string, unknown>): Promise<Resource>;
  /** Создаёт бронь от имени указанного актёра (ожидает 201). */
  createBooking(
    actor: ChatUser,
    body: Record<string, unknown>,
    key?: string,
  ): Promise<CreateResourceBookingResponse>;
  /** Разбирает стандартный ответ ошибки API. */
  errorOf(res: Response): Promise<ApiErrorResponse>;
  /** Регистрирует созданный кастомный атрибут для удаления в teardown. */
  trackDefinition(id: string): void;
  cleanup(): Promise<void>;
}

/** Создаёт уникальную метку прогона для имён типов ресурсов (избегает коллизий в `nodus_test`). */
export function runTag(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

/** Поднимает живое приложение `AppModule` и создаёт 4 учётки для тестов #470. */
export async function setupCalendarFixture(): Promise<CalendarTestFixture> {
  const fx = await setupChatFixture(['user', 'aho', 'driver', 'admin']);
  await fx.prisma.featureFlag.upsert({
    where: { key: 'calendar' },
    update: { enabled: true },
    create: { key: 'calendar', enabled: true },
  });
  await fx.app.get(FeatureFlagService).setEnabled('calendar', true);

  const sign = async (u: ChatUser, permissions: string[]): Promise<ChatUser> => ({
    ...u,
    token: await fx.app
      .get(TokenService)
      .signAccessToken(
        { id: u.id, email: u.email, displayName: u.displayName, permissions },
        'calendar-integration-session',
      ),
  });

  const user = await sign(fx.users.user, [Permission.DIRECTORY_READ]);
  const aho = await sign(fx.users.aho, [Permission.DIRECTORY_READ]);
  const driver = await sign(fx.users.driver, [Permission.DIRECTORY_READ]);
  const admin = await sign(fx.users.admin, [
    Permission.DIRECTORY_READ,
    Permission.WORKFLOW_MANAGE,
    Permission.CALENDAR_MANAGE_ALL,
    Permission.CUSTOM_FIELD_MANAGE,
  ]);

  const createdTypeIds: string[] = [];
  const createdResourceIds: string[] = [];
  const createdDefIds: string[] = [];

  return {
    fx,
    user,
    aho,
    driver,
    admin,
    async createType(body) {
      const res = await fx.api(admin, 'POST', '/resources/types', { body });
      expect(res.status, await res.clone().text()).toBe(201);
      const parsed = resourceTypeSchema.parse(await res.json());
      createdTypeIds.push(parsed.id);
      return parsed;
    },
    async createResource(actor, body) {
      const res = await fx.api(actor, 'POST', '/resources', { body });
      expect(res.status, await res.clone().text()).toBe(201);
      const parsed = resourceSchema.parse(await res.json());
      createdResourceIds.push(parsed.id);
      return parsed;
    },
    async createBooking(actor, body, key) {
      const res = await fx.api(actor, 'POST', '/resources/bookings', { body, key });
      expect(res.status, await res.clone().text()).toBe(201);
      return createResourceBookingResponseSchema.parse(await res.json());
    },
    async errorOf(res) {
      return apiErrorResponseSchema.parse(await res.json());
    },
    trackDefinition(id) {
      createdDefIds.push(id);
    },
    async cleanup() {
      await quiesceOutbox(fx.app.get(EventDispatcher));
      await fx.app.get(FeatureFlagService).setEnabled('calendar', true);
      if (createdResourceIds.length > 0) {
        await fx.prisma.resourceBooking.deleteMany({
          where: { resourceId: { in: createdResourceIds } },
        });
        await fx.prisma.resourceBookingSeries.deleteMany({
          where: { resourceId: { in: createdResourceIds } },
        });
        await fx.prisma.resource.deleteMany({ where: { id: { in: createdResourceIds } } });
      }
      if (createdTypeIds.length > 0) {
        await fx.prisma.resourceType.updateMany({
          where: { id: { in: createdTypeIds } },
          data: { linkedResourceTypeId: null },
        });
        await fx.prisma.fieldBinding.deleteMany({
          where: { targetKind: 'resource_type', targetId: { in: createdTypeIds } },
        });
        await fx.prisma.resourceType.deleteMany({ where: { id: { in: createdTypeIds } } });
      }
      if (createdDefIds.length > 0) {
        await fx.prisma.fieldDefinition.deleteMany({ where: { id: { in: createdDefIds } } });
      }
      await fx.prisma.notification.deleteMany({
        where: { userId: { in: [user.id, aho.id, driver.id, admin.id] } },
      });
      await fx.cleanup();
    },
  };
}
