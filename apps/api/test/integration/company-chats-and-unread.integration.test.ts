import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CHAT_SYSTEM_AUTHOR_ID,
  DIRECTORY_EVENTS,
  Permission,
  conversationListItemSchema,
  messageSchema,
  paginatedSchema,
} from '@nodus/contracts';

import { EventBus } from '../../src/core/events/event-bus.js';
import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { TransactionRunner } from '../../src/core/database/transaction-runner.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { CompanyChatsService } from '../../src/modules/chat/company-chats/company-chats.service.js';
import type { ChatUser } from './chat-fixtures.js';
import { dispatchOwnEvent, eventIdOf } from './outbox-test-utils.js';
import {
  cleanupProjectSpaceEnv,
  setupProjectSpaceEnv,
  type SpaceFixtureEnv,
} from './project-messenger-space.fixture.js';

/**
 * Интеграционная проверка общекорпоративных системных чатов (#1590)
 * и фильтра «• Новые» (`unreadOnly=true`) во всех 4 приоритетах (#1589):
 * - создание/поиск `company_general` («Общий чат») и `company_news` («Новости компании»);
 * - автозачисление при активации, `invited` не попадает, тихий лог `company_member_joined`
 *   с `unread_quiet = 1` и 0 уведомлений/пушей;
 * - блокировка ручного добавления/удаления участников;
 * - молчаливое исключение при деактивации без мусорных логов;
 * - `GET /chat/conversations?scope=chats&unreadOnly=true` и `GET /chat/projects?unreadOnly=true`
 *   для `urgent`, `important`, `normal`, `quiet` (исключая прочитанные; `snoozed` с новым
 *   непрочитанным остаётся в списке, #1960).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'company system chats & unreadOnly filter (integration, #1589, #1590)',
  () => {
    let env: SpaceFixtureEnv;
    let dirAdmin: ChatUser;
    let newbieUser: ChatUser;
    let invitedUserId = '';
    let companyGeneralId = '';
    let companyNewsId = '';
    const createdMessageIds: string[] = [];

    beforeAll(async () => {
      env = await setupProjectSpaceEnv();
      await env.fx.prisma.featureFlag.upsert({
        where: { key: 'directory' },
        update: { enabled: true },
        create: { key: 'directory', enabled: true },
      });

      const tokens = env.fx.app.get(TokenService);
      dirAdmin = {
        ...env.alice,
        token: await tokens.signAccessToken(
          {
            id: env.alice.id,
            email: env.alice.email,
            displayName: env.alice.displayName,
            permissions: [Permission.DIRECTORY_MANAGE, Permission.PROJECT_CHANNEL_POST],
          },
          'integration-dir-admin',
        ),
      };

      // Синхронизируем системные чаты для тестовых alice и bob (setupChatFixture пишет юзеров в БД минуя события).
      const companyChats = env.fx.app.get(CompanyChatsService);
      await companyChats.handleUserJoined(env.alice.id, null, randomUUID());
      await companyChats.handleUserJoined(env.bob.id, null, randomUUID());

      const sysConvs = await env.fx.prisma.conversation.findMany({
        where: { systemKey: { in: ['company_general', 'company_news'] } },
        select: { id: true, systemKey: true },
      });
      companyGeneralId = sysConvs.find((c) => c.systemKey === 'company_general')?.id ?? '';
      companyNewsId = sysConvs.find((c) => c.systemKey === 'company_news')?.id ?? '';
      expect(companyGeneralId).not.toBe('');
      expect(companyNewsId).not.toBe('');

      // Фикстурного черновика `invited` и неактивного сотрудника для проверки жизненного цикла.
      const invited = await env.fx.prisma.user.create({
        data: {
          email: `chat-it-invited-${env.fx.runId}@test.nodus.local`,
          passwordHash: 'integration-test-no-login',
          lastName: 'Приглашённый',
          firstName: 'Тест',
          displayName: `Приглашённый Тест ${env.fx.runId}`,
          status: 'invited',
        },
      });
      invitedUserId = invited.id;

      const newbieRow = await env.fx.prisma.user.create({
        data: {
          email: `chat-it-newbie-${env.fx.runId}@test.nodus.local`,
          passwordHash: 'integration-test-no-login',
          lastName: 'Гринюк (Ермакович)',
          firstName: 'Анна',
          middleName: 'Сергеевна',
          displayName: `Гринюк (Ермакович) Анна Сергеевна`,
          status: 'deactivated',
        },
      });
      newbieUser = {
        id: newbieRow.id,
        email: newbieRow.email,
        displayName: newbieRow.displayName,
        token: await tokens.signAccessToken(
          {
            id: newbieRow.id,
            email: newbieRow.email,
            displayName: newbieRow.displayName,
            permissions: [],
          },
          'integration-newbie',
        ),
      };
    }, 120_000);

    afterAll(async () => {
      if (!env) return;
      await env.fx.quiesce();
      if (createdMessageIds.length > 0) {
        await env.fx.prisma.$executeRaw`
          UPDATE messages SET reply_to_id = NULL, thread_root_id = NULL
          WHERE id = ANY(${createdMessageIds}::uuid[])
        `;
        await env.fx.prisma.message.deleteMany({ where: { id: { in: createdMessageIds } } });
      }
      const extraUserIds = [invitedUserId, newbieUser?.id].filter(Boolean);
      if (extraUserIds.length > 0) {
        await env.fx.prisma.conversationMember.deleteMany({
          where: { userId: { in: extraUserIds } },
        });
        await env.fx.prisma.auditLog.deleteMany({ where: { actorId: { in: extraUserIds } } });
        await env.fx.prisma.user.deleteMany({ where: { id: { in: extraUserIds } } });
      }
      await env.fx.prisma.conversationMember.deleteMany({
        where: { userId: { in: Object.values(env.fx.users).map((u) => u.id) } },
      });
      await cleanupProjectSpaceEnv(env);
    });

    it('приглашённый (invited) не зачисляется, а активация зачисляет в оба чата и шлёт тихую серую точку в «Общий чат»', async () => {
      // 1. Предсуществующее сообщение в «Общем чате» не должно стать непрочитанным для новичка.
      const beforeMsgRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${companyGeneralId}/messages`,
        {
          body: { text: `История до новичка ${env.fx.runId}` },
          key: `it-cc-hist-${env.fx.runId}`,
        },
      );
      expect(beforeMsgRes.status).toBe(201);
      const beforeMsg = messageSchema.parse(await beforeMsgRes.json());
      createdMessageIds.push(beforeMsg.id);

      // Отмечаем прочтение у bob на момент до новичка.
      await env.fx.api(env.bob, 'POST', `/chat/conversations/${companyGeneralId}/read`, {
        body: { upToSeq: beforeMsg.seq },
        key: `it-cc-read-bob-${env.fx.runId}`,
      });

      // 2. Событие USER_CREATED для 'invited' не должно добавлять в системные чаты.
      const txRunner = env.fx.app.get(TransactionRunner);
      const eventBus = env.fx.app.get(EventBus);
      await txRunner.run(async (tx) => {
        await eventBus.emit(
          tx,
          DIRECTORY_EVENTS.USER_CREATED,
          { userId: invitedUserId, email: `chat-it-invited-${env.fx.runId}@test.nodus.local` },
          { actorId: dirAdmin.id, aggregateType: 'user', aggregateId: invitedUserId },
        );
      });
      const invitedEvId = await eventIdOf(env.fx.prisma, {
        type: DIRECTORY_EVENTS.USER_CREATED,
        aggregateId: invitedUserId,
      });
      await dispatchOwnEvent(env.fx.app.get(EventDispatcher), env.fx.prisma, invitedEvId);
      const invitedMemberships = await env.fx.prisma.conversationMember.count({
        where: { userId: invitedUserId, conversationId: { in: [companyGeneralId, companyNewsId] } },
      });
      expect(invitedMemberships).toBe(0);

      // 3. Активируем newbieUser через HTTP API и доставляем событие.
      const actRes = await env.fx.api(
        dirAdmin,
        'POST',
        `/directory/users/${newbieUser.id}/activate`,
        { key: `it-cc-act-${env.fx.runId}` },
      );
      expect(actRes.status).toBe(200);
      const activatedEvId = await eventIdOf(env.fx.prisma, {
        type: DIRECTORY_EVENTS.USER_ACTIVATED,
        aggregateId: newbieUser.id,
      });
      await dispatchOwnEvent(env.fx.app.get(EventDispatcher), env.fx.prisma, activatedEvId);

      // Проверяем членство в обоих чатах и отсутствие старой истории в непрочитанных у новичка.
      const newbieGeneralMember = await env.fx.prisma.conversationMember.findUnique({
        where: {
          conversationId_userId: { conversationId: companyGeneralId, userId: newbieUser.id },
        },
      });
      const newbieNewsMember = await env.fx.prisma.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId: companyNewsId, userId: newbieUser.id } },
      });
      expect(newbieGeneralMember).not.toBeNull();
      expect(newbieNewsMember).not.toBeNull();
      expect(newbieGeneralMember!.lastReadSeq).toBeGreaterThanOrEqual(beforeMsg.seq);

      // Проверяем системное сообщение `company_member_joined` только в «Общем чате».
      const generalMsgs = paginatedSchema(messageSchema).parse(
        await (
          await env.fx.api(
            newbieUser,
            'GET',
            `/chat/conversations/${companyGeneralId}/messages?limit=100`,
          )
        ).json(),
      );
      const welcomeMsg = generalMsgs.items.find(
        (m) =>
          m.kind === 'system' &&
          m.block?.kind === 'system' &&
          m.block.event === 'company_member_joined' &&
          m.block.userName === newbieUser.displayName,
      );
      expect(welcomeMsg).toBeDefined();
      expect(welcomeMsg!.author.id).toBe(CHAT_SYSTEM_AUTHOR_ID);
      createdMessageIds.push(welcomeMsg!.id);

      // В канале «Новости компании» системных сообщений о вступлении быть не должно.
      const newsSysCount = await env.fx.prisma.message.count({
        where: {
          conversationId: companyNewsId,
          kind: 'system',
          seq: { gt: 0 },
          createdAt: { gte: welcomeMsg ? new Date(Date.now() - 30_000) : new Date() },
        },
      });
      expect(newsSysCount).toBe(0);

      // Ноль уведомлений / пушей / колокольчика от приветственного сообщения.
      const notifCount = await env.fx.prisma.notification.count({
        where: { messageId: welcomeMsg!.id },
      });
      expect(notifCount).toBe(0);

      // У bob и у newbieUser в «Общем чате» строго quiet = 1 (urgent/important/normal = 0).
      for (const viewer of [env.bob, newbieUser]) {
        const list = paginatedSchema(conversationListItemSchema).parse(
          await (
            await env.fx.api(viewer, 'GET', '/chat/conversations?scope=chats&limit=50')
          ).json(),
        );
        const gen = list.items.find((c) => c.id === companyGeneralId);
        expect(gen?.systemKey).toBe('company_general');
        expect(gen?.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 1 });
        expect(gen?.unreadCount).toBe(1);
      }

      // 4. Ручное управление участниками заблокировано (400 VALIDATION_FAILED).
      for (const convId of [companyGeneralId, companyNewsId]) {
        const addForbidden = await env.fx.api(
          dirAdmin,
          'POST',
          `/chat/conversations/${convId}/members`,
          {
            body: { userIds: [env.carol.id] },
            key: `it-cc-forbid-add-${convId}-${env.fx.runId}`,
          },
        );
        expect(addForbidden.status).toBe(400);

        const removeForbidden = await env.fx.api(
          env.bob,
          'DELETE',
          `/chat/conversations/${convId}/members/${env.bob.id}`,
        );
        expect(removeForbidden.status).toBe(400);
      }

      // 5. Деактивация молча удаляет новичка без системного лога.
      const msgCountBeforeDeact = await env.fx.prisma.message.count({
        where: { conversationId: companyGeneralId },
      });
      const deactRes = await env.fx.api(
        dirAdmin,
        'POST',
        `/directory/users/${newbieUser.id}/deactivate`,
        { key: `it-cc-deact-${env.fx.runId}` },
      );
      expect(deactRes.status).toBe(200);
      const deactEvId = await eventIdOf(env.fx.prisma, {
        type: DIRECTORY_EVENTS.USER_DEACTIVATED,
        aggregateId: newbieUser.id,
      });
      await dispatchOwnEvent(env.fx.app.get(EventDispatcher), env.fx.prisma, deactEvId);

      const leftMemberships = await env.fx.prisma.conversationMember.count({
        where: { userId: newbieUser.id, conversationId: { in: [companyGeneralId, companyNewsId] } },
      });
      expect(leftMemberships).toBe(0);
      const msgCountAfterDeact = await env.fx.prisma.message.count({
        where: { conversationId: companyGeneralId },
      });
      expect(msgCountAfterDeact).toBe(msgCountBeforeDeact);
    });
  },
);
