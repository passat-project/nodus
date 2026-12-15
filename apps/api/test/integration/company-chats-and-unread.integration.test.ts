import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CHAT_SYSTEM_AUTHOR_ID,
  DIRECTORY_EVENTS,
  Permission,
  chatUnreadSummarySchema,
  conversationListItemSchema,
  messageSchema,
  paginatedSchema,
  projectMessengerItemSchema,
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
  createSpaceProject,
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
 *   для `urgent`, `important`, `normal`, `quiet` (исключая прочитанные и `snoozed`).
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
    const createdGroupIds: string[] = [];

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
      if (createdGroupIds.length > 0) {
        await env.fx.prisma.$executeRaw`
          UPDATE messages SET reply_to_id = NULL, thread_root_id = NULL
          WHERE conversation_id = ANY(${createdGroupIds}::uuid[])
        `;
        await env.fx.prisma.conversation.deleteMany({ where: { id: { in: createdGroupIds } } });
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

    it('фильтр «• Новые» (unreadOnly=true) возвращает все 4 приоритета и скрывает прочитанные и snoozed', async () => {
      // В предыдущем тесте у bob в companyGeneralId уже остался quiet = 1 (от приветствия новичка).
      // Дополняем группы и личку для остальных 3 приоритетов + прочитанный/отложенный контроль:
      const createGroup = async (
        keySlug: string,
        title: string,
        extraUsers: string[] = [env.bob.id],
      ) => {
        const res = await env.fx.api(env.alice, 'POST', '/chat/conversations', {
          body: { type: 'group', title, memberIds: extraUsers },
          key: `it-uo-grp-${keySlug}-${env.fx.runId}`,
        });
        expect(res.status).toBe(201);
        const conv = conversationListItemSchema.parse(await res.json());
        createdGroupIds.push(conv.id);
        return conv.id;
      };

      const normalGroupId = await createGroup('normal', `Обычный-${env.fx.runId}`);
      const urgentMutedGroupId = await createGroup('urgent', `СрочныйMute-${env.fx.runId}`);
      const snoozedGroupId = await createGroup('snoozed', `Отложенный-${env.fx.runId}`);
      const readGroupId = await createGroup('read', `Прочитанный-${env.fx.runId}`);

      const directRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/direct/${env.bob.id}`,
        {
          key: `it-uo-dm-${env.fx.runId}`,
        },
      );
      expect(directRes.status).toBe(201);
      const directId = conversationListItemSchema.parse(await directRes.json()).id;
      createdGroupIds.push(directId);

      // normal = 1
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${normalGroupId}/messages`, {
        body: { text: 'Обычное непрочитанное' },
        key: `it-uo-m1-${env.fx.runId}`,
      });
      // important = 1 (личка)
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${directId}/messages`, {
        body: { text: 'Важное в личке' },
        key: `it-uo-m2-${env.fx.runId}`,
      });
      // urgent = 1 (молния в замьюченном чате)
      await env.fx.api(env.bob, 'PATCH', `/chat/conversations/${urgentMutedGroupId}`, {
        body: { muted: true },
        key: `it-uo-mute-${env.fx.runId}`,
      });
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${urgentMutedGroupId}/messages`, {
        body: { text: 'Срочное с молнией', urgent: true },
        key: `it-uo-m3-${env.fx.runId}`,
      });
      // snoozed с непрочитанным → НЕ должен попадать в unreadOnly=true
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${snoozedGroupId}/messages`, {
        body: { text: 'Отложено' },
        key: `it-uo-m4-${env.fx.runId}`,
      });
      await env.fx.api(env.bob, 'PATCH', `/chat/conversations/${snoozedGroupId}`, {
        body: { snoozed: true },
        key: `it-uo-snz-${env.fx.runId}`,
      });
      // прочитанный → НЕ должен попадать в unreadOnly=true
      const readMsgRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${readGroupId}/messages`,
        {
          body: { text: 'Уже прочитано' },
          key: `it-uo-m5-${env.fx.runId}`,
        },
      );
      const readSeq = ((await readMsgRes.json()) as { seq: number }).seq;
      await env.fx.api(env.bob, 'POST', `/chat/conversations/${readGroupId}/read`, {
        body: { upToSeq: readSeq },
        key: `it-uo-rd-${env.fx.runId}`,
      });

      const unreadList = paginatedSchema(conversationListItemSchema).parse(
        await (
          await env.fx.api(
            env.bob,
            'GET',
            '/chat/conversations?scope=chats&unreadOnly=true&limit=50',
          )
        ).json(),
      );
      const ids = new Set(unreadList.items.map((c) => c.id));
      expect(ids.has(companyGeneralId)).toBe(true); // quiet
      expect(ids.has(normalGroupId)).toBe(true); // normal
      expect(ids.has(directId)).toBe(true); // important
      expect(ids.has(urgentMutedGroupId)).toBe(true); // urgent
      expect(ids.has(snoozedGroupId)).toBe(false);
      expect(ids.has(readGroupId)).toBe(false);

      const summary = chatUnreadSummarySchema.parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/conversations/unread-summary')).json(),
      );
      expect(summary.chats.urgent).toBeGreaterThanOrEqual(1);
      expect(summary.chats.important).toBeGreaterThanOrEqual(1);
      expect(summary.chats.normal).toBeGreaterThanOrEqual(1);
      expect(summary.chats.quiet).toBeGreaterThanOrEqual(1);

      // Проверяем также вкладку «Проекты» с `unreadOnly=true`:
      const projUnread = await createSpaceProject(env, {
        name: `Новые-проект ${env.fx.runId}`,
        memberIds: [env.bob.id],
      });
      const projRead = await createSpaceProject(env, {
        name: `Чистый-проект ${env.fx.runId}`,
        memberIds: [env.bob.id],
      });
      const projUnreadChatId = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.alice, 'GET', `/chat/conversations/by-project/${projUnread.id}/chat`)
        ).json(),
      ).id;
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${projUnreadChatId}/messages`, {
        body: { text: 'Сообщение в проекте' },
        key: `it-uo-pm-${env.fx.runId}`,
      });

      const projectsFiltered = paginatedSchema(projectMessengerItemSchema).parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/projects?unreadOnly=true&limit=50')).json(),
      );
      expect(projectsFiltered.items.some((p) => p.id === projUnread.id)).toBe(true);
      expect(projectsFiltered.items.some((p) => p.id === projRead.id)).toBe(false);
    });
  },
);
