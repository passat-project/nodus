import { expect } from 'vitest';
import {
  Permission,
  absenceListSchema,
  apiErrorResponseSchema,
  createAbsenceResultSchema,
  type Absence,
  type ApiErrorResponse,
  type CreateAbsenceResult,
} from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { quiesceOutbox } from './outbox-test-utils.js';

/**
 * Фикстура интеграционных тестов отсутствий (#1097): живое приложение на
 * общей фикстуре чата, флаг модуля включён, четыре сотрудника с разными
 * правами. Подчинённость — по оргструктуре (`manager_id`), права — в токене.
 * Уборка — события агрегата `absence`; сами записи уходят каскадом вместе
 * с пользователями прогона.
 */
export interface AbsencesTestFixture {
  fx: ChatTestFixture<'alice' | 'bob' | 'carol' | 'dave'>;
  /** Сотрудница без прав на чужие отсутствия. */
  employee: ChatUser;
  /** Её руководитель: ведёт отсутствия подчинённых. */
  head: ChatUser;
  /** Отдел кадров с правом согласования (`absence.manage` + `absence.approve`). */
  hr: ChatUser;
  /** Администратор без `absence.approve` (`absence.manage` без чужой очереди, В2). */
  admin: ChatUser;
  /** Посторонний сотрудник — не подчинённый руководителя. */
  stranger: ChatUser;
  /** Добавить отсутствие (ожидает 201) и запомнить его для уборки. */
  add(actor: ChatUser, body: Record<string, unknown>, key?: string): Promise<CreateAbsenceResult>;
  /** Отсутствия сотрудника за год глазами зрителя. */
  windowOf(viewer: ChatUser, userId: string, year: number): Promise<Absence[]>;
  errorOf(res: Response): Promise<ApiErrorResponse>;
  cleanup(): Promise<void>;
}

export async function setupAbsencesFixture(): Promise<AbsencesTestFixture> {
  const fx = await setupChatFixture(['alice', 'bob', 'carol', 'dave']);
  await fx.prisma.featureFlag.upsert({
    where: { key: 'absences' },
    update: { enabled: true },
    create: { key: 'absences', enabled: true },
  });
  await fx.app.get(FeatureFlagService).setEnabled('absences', true);
  await fx.prisma.user.update({
    where: { id: fx.users.alice.id },
    data: { managerId: fx.users.bob.id },
  });

  const withPermissions = async (user: ChatUser, permissions: string[]): Promise<ChatUser> => ({
    ...user,
    token: await fx.app
      .get(TokenService)
      .signAccessToken(
        { id: user.id, email: user.email, displayName: user.displayName, permissions },
        'integration-test-session',
      ),
  });
  const read = Permission.DIRECTORY_READ;
  const created: string[] = [];

  return {
    fx,
    employee: await withPermissions(fx.users.alice, [read]),
    head: await withPermissions(fx.users.bob, [read, Permission.ABSENCE_MANAGE_SUBORDINATES]),
    hr: await withPermissions(fx.users.carol, [
      read,
      Permission.ABSENCE_MANAGE,
      Permission.ABSENCE_APPROVE,
    ]),
    admin: await withPermissions(fx.users.carol, [read, Permission.ABSENCE_MANAGE]),
    stranger: await withPermissions(fx.users.dave, [read]),
    async add(actor, body, key) {
      const res = await fx.api(actor, 'POST', '/absences', { body, key });
      expect(res.status, await res.clone().text()).toBe(201);
      const result = createAbsenceResultSchema.parse(await res.json());
      if (!created.includes(result.id)) created.push(result.id);
      return result;
    },
    async windowOf(viewer, userId, year) {
      const res = await fx.api(
        viewer,
        'GET',
        `/absences?from=${year}-01-01&to=${year}-12-31&userId=${userId}`,
      );
      expect(res.status).toBe(200);
      const page = absenceListSchema.parse(await res.json());
      expect(page.nextCursor).toBeNull();
      return page.items;
    },
    async errorOf(res) {
      return apiErrorResponseSchema.parse(await res.json());
    },
    async cleanup() {
      await quiesceOutbox(fx.app.get(EventDispatcher));
      const userIds = Object.values(fx.users).map((user) => user.id);
      await fx.prisma.absence.deleteMany({
        where: { userId: { in: userIds } },
      });
      await fx.prisma.absenceHistory.deleteMany({
        where: { userId: { in: userIds } },
      });
      await fx.prisma.event.deleteMany({
        where: { aggregateType: 'absence', aggregateId: { in: created } },
      });
      await fx.cleanup();
    },
  };
}
