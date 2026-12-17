import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversationListItemSchema, messageSchema, paginatedSchema } from '@nodus/contracts';

import { PrismaService } from '../../src/core/database/prisma.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * #1595: пустой личный чат (0 живых несистемных сообщений и нет черновика)
 * не показывается в списке бесед; появляется с черновиком или первым живым
 * сообщением. Исключения: «Избранное», группы, каналы, системные беседы
 * компании; поиск по имени собеседника фильтр списка не применяет.
 */

// Дефолты матрицы прав (контракт conversationPermissionsSchema).
const DEFAULT_PERMISSIONS = {
  changeInfo: 'admin',
  addMembers: 'member',
  removeMembers: 'admin',
  post: 'member',
  manageSettings: 'owner',
};

describe.skipIf(!process.env.DATABASE_URL)(
  'chat: пустые личные чаты в списке (integration, #1595)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob' | 'carol'>;
    let prisma: PrismaService;
    let alice: ChatUser;
    let bob: ChatUser;
    let carol: ChatUser;

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob', 'carol']);
      prisma = fx.prisma;
      ({ alice, bob, carol } = fx.users);
    }, 120_000);

    afterAll(async () => {
      await fx?.cleanup();
    });

    it('скрывает пустой direct, показывает с черновиком/сообщением; исключения и поиск', async () => {
      const listIds = async (user: ChatUser): Promise<string[]> =>
        (await fx.listConversations(user)).items.map((i) => i.id);

      // Пустая личка, созданная открытием профиля: не видна обоим до первого сообщения/черновика.
      const created = await fx.api(alice, 'POST', `/chat/conversations/direct/${bob.id}`);
      expect(created.status).toBe(201);
      const direct = conversationListItemSchema.parse(await created.json());
      expect(await listIds(alice)).not.toContain(direct.id);
      expect(await listIds(bob)).not.toContain(direct.id);

      // В поиске по имени собеседника пустая личка находится (фильтр списка не применяется).
      const found = await fx.api(
        alice,
        'GET',
        `/chat/conversations?search=${encodeURIComponent(`Чатов${fx.runId} Борис`)}`,
      );
      expect(found.status).toBe(200);
      const foundItems = paginatedSchema(conversationListItemSchema).parse(
        await found.json(),
      ).items;
      expect(foundItems.map((i) => i.id)).toContain(direct.id);

      // Черновик текущего пользователя поднимает беседу в его списке, но не в чужом.
      const draft = await fx.api(alice, 'PUT', `/chat/conversations/${direct.id}/draft`, {
        body: { text: 'черновик' },
      });
      expect(draft.status).toBe(200);
      expect(await listIds(alice)).toContain(direct.id);
      expect(await listIds(bob)).not.toContain(direct.id);

      // Пустой черновик снова скрывает беседу.
      const cleared = await fx.api(alice, 'PUT', `/chat/conversations/${direct.id}/draft`, {
        body: { text: '' },
      });
      expect(cleared.status).toBe(200);
      expect(await listIds(alice)).not.toContain(direct.id);

      // Первое живое несистемное сообщение показывает беседу обоим участникам.
      const sent = await fx.api(alice, 'POST', `/chat/conversations/${direct.id}/messages`, {
        body: { text: 'Привет, Борис' },
      });
      expect(sent.status).toBe(201);
      const message = messageSchema.parse(await sent.json());
      expect(await listIds(alice)).toContain(direct.id);
      expect(await listIds(bob)).toContain(direct.id);

      // Удалённое (надгробие) сообщение перепиской не считается — беседа снова скрыта.
      await prisma.message.update({
        where: { id: message.id },
        data: { deletedAt: new Date() },
      });
      expect(await listIds(alice)).not.toContain(direct.id);

      // Личка только с системным сообщением не показывается в списке.
      const sysPair = await fx.api(bob, 'POST', `/chat/conversations/direct/${carol.id}`);
      expect(sysPair.status).toBe(201);
      const sysDirect = conversationListItemSchema.parse(await sysPair.json());
      await prisma.message.create({
        data: {
          conversationId: sysDirect.id,
          seq: BigInt(1),
          authorId: bob.id,
          clientMessageId: `sys-1595-${fx.runId}`,
          kind: 'system',
          payload: { event: 'company_member_joined' },
        },
      });
      await prisma.conversation.update({
        where: { id: sysDirect.id },
        data: { lastSeq: BigInt(1), lastMessageAt: new Date() },
      });
      expect(await listIds(bob)).not.toContain(sysDirect.id);

      // Исключения: «Избранное» (с собой), группы и каналы с 0 сообщений всегда видны.
      const notesRes = await fx.api(alice, 'POST', `/chat/conversations/direct/${alice.id}`);
      expect(notesRes.status).toBe(201);
      const notes = conversationListItemSchema.parse(await notesRes.json());
      expect(await listIds(alice)).toContain(notes.id);

      const groupRes = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `Пустая группа ${fx.runId}`, memberIds: [bob.id] },
      });
      expect(groupRes.status).toBe(201);
      const emptyGroup = conversationListItemSchema.parse(await groupRes.json());
      expect(await listIds(alice)).toContain(emptyGroup.id);

      const channelRes = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'project_channel', title: `Пустой канал ${fx.runId}` },
      });
      expect(channelRes.status).toBe(201);
      const emptyChannel = conversationListItemSchema.parse(await channelRes.json());
      expect(await listIds(alice)).toContain(emptyChannel.id);

      // Системные корпоративные беседы с 0 сообщений не скрываются.
      for (const [key, type, title] of [
        ['company_general', 'group', 'Общий чат'],
        ['company_news', 'project_channel', 'Новости компании'],
      ] as const) {
        let row = await prisma.conversation.findFirst({
          where: { systemKey: key },
          select: { id: true },
        });
        if (!row) {
          row = await prisma.conversation.create({
            data: {
              type,
              systemKey: key,
              title,
              createdBy: alice.id,
              permissions: DEFAULT_PERMISSIONS,
            },
            select: { id: true },
          });
        }
        await prisma.conversationMember.upsert({
          where: { conversationId_userId: { conversationId: row.id, userId: alice.id } },
          update: {},
          create: { conversationId: row.id, userId: alice.id, role: 'member' },
        });
        expect(await listIds(alice)).toContain(row.id);
      }
    });
  },
);
