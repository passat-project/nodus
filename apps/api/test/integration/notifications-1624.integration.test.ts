import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { RedisStreamPublisher } from '../../src/core/events/redis-stream-publisher.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { quiesceOutbox } from './outbox-test-utils.js';

/**
 * Интеграционная проверка доработок уведомлений #1624 на живом PostgreSQL + Redis:
 * 1) Тихая правка по умолчанию молчит; громкая правка (notifyReaders: true) шлёт
 *    `chat.message_edited` (medium) строго прочитавшим до правки (не автору и не
 *    нечитавшим); повторная тихая правка не затирает `editNotifiedAt`.
 * 2) Изоляция ленты и треда в `MessageReadHandler`: чтение ленты не гасит
 *    непрочитанный ответ в треде, а чтение треда — гасит.
 * 3) Громкая правка в личке поднимает серый счётчик `unread.normal=1` (а не `important`).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'notifications #1624: правки и треды (integration)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob' | 'carol'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let carol: ChatUser;
    let dispatcher: EventDispatcher;
    let publisher: RedisStreamPublisher;
    let prisma: PrismaService;

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob', 'carol']);
      ({ alice, bob, carol } = fx.users);
      dispatcher = fx.app.get(EventDispatcher);
      publisher = fx.app.get(RedisStreamPublisher);
      prisma = fx.app.get(PrismaService);
      await quiesceOutbox(dispatcher);
    }, 120_000);

    afterAll(async () => {
      await fx?.cleanup();
    });

    /** Прогнать outbox до тишины (журнал + публикация в Redis Stream). */
    async function runPipeline(): Promise<void> {
      for (let round = 0; round < 8; round += 1) {
        await dispatcher.dispatchPending();
        await publisher.publishPending();
        const pending = await prisma.event.count({
          where: { OR: [{ publishedAt: null }, { fanoutAt: null }] },
        });
        if (pending === 0 && round >= 1) return;
      }
    }

    /** Find-or-create личной беседы двух пользователей. */
    async function directId(user: ChatUser, peer: ChatUser): Promise<string> {
      const res = await fx.api(user, 'POST', `/chat/conversations/direct/${peer.id}`);
      expect([200, 201]).toContain(res.status);
      return ((await res.json()) as { id: string }).id;
    }

    it('тихая правка молчит; громкая правка — medium только прочитавшему и не затирается тихой', async () => {
      const groupRes = await fx.api(bob, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `EditNotify ${fx.runId}`, memberIds: [alice.id, carol.id] },
        key: `n1624-e-conv-${fx.runId}`,
      });
      expect(groupRes.status).toBe(201);
      const conversationId = ((await groupRes.json()) as { id: string }).id;

      const message = (await (
        await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'исходный текст правки' },
          key: `n1624-e-msg-${fx.runId}`,
        })
      ).json()) as { id: string; seq: number };

      // Alice прочитала сообщение до правки, Carol — не читала.
      const readRes = await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/read`, {
        body: { upToSeq: message.seq },
        key: `n1624-e-read-${fx.runId}`,
      });
      expect(readRes.status).toBe(200);
      const readBody = (await readRes.json()) as { readAt: string | null };
      expect(readBody.readAt).toBeTruthy();

      // 1) Тихая правка: editNotifiedAt=null, уведомления нет ни у кого.
      const silentPatch = await fx.api(
        bob,
        'PATCH',
        `/chat/conversations/${conversationId}/messages/${message.id}`,
        { body: { text: 'тихая опечатка' }, key: `n1624-e-silent-${fx.runId}` },
      );
      expect(silentPatch.status).toBe(200);
      const silentDto = (await silentPatch.json()) as {
        editedAt: string | null;
        editNotifiedAt: string | null;
      };
      expect(silentDto.editedAt).toBeTruthy();
      expect(silentDto.editNotifiedAt).toBeNull();
      await runPipeline();

      const aliceSilent = (await (
        await fx.api(alice, 'GET', '/notifications?filter=unread&limit=100')
      ).json()) as { items: Array<{ kind: string; conversationId: string }> };
      expect(
        aliceSilent.items.some(
          (i) => i.conversationId === conversationId && i.kind === 'chat.message_edited',
        ),
      ).toBe(false);

      // 2) Громкая правка: medium строго прочитавшей Alice; Carol и Bob не получают.
      const loudPatch = await fx.api(
        bob,
        'PATCH',
        `/chat/conversations/${conversationId}/messages/${message.id}`,
        {
          body: { text: 'важное изменение', notifyReaders: true },
          key: `n1624-e-loud-${fx.runId}`,
        },
      );
      expect(loudPatch.status).toBe(200);
      const loudDto = (await loudPatch.json()) as { editNotifiedAt: string | null };
      expect(loudDto.editNotifiedAt).toBeTruthy();
      await runPipeline();

      const aliceList = (await (
        await fx.api(alice, 'GET', '/notifications?filter=unread&limit=100')
      ).json()) as {
        items: Array<{
          priority: string;
          kind: string;
          preview: string | null;
          conversationId: string;
        }>;
      };
      const edited = aliceList.items.find(
        (i) => i.conversationId === conversationId && i.kind === 'chat.message_edited',
      );
      expect(edited?.priority).toBe('medium');
      expect(edited?.preview).toBe('важное изменение');

      for (const excluded of [carol, bob]) {
        const list = (await (
          await fx.api(excluded, 'GET', '/notifications?filter=unread&limit=100')
        ).json()) as { items: Array<{ kind: string; conversationId: string }> };
        expect(
          list.items.some(
            (i) => i.conversationId === conversationId && i.kind === 'chat.message_edited',
          ),
        ).toBe(false);
      }

      // 3) Повторная тихая правка не затирает editNotifiedAt.
      const afterSilent = await fx.api(
        bob,
        'PATCH',
        `/chat/conversations/${conversationId}/messages/${message.id}`,
        { body: { text: 'финальная опечатка' }, key: `n1624-e-silent2-${fx.runId}` },
      );
      expect(afterSilent.status).toBe(200);
      const afterSilentDto = (await afterSilent.json()) as { editNotifiedAt: string | null };
      expect(afterSilentDto.editNotifiedAt).toBe(loudDto.editNotifiedAt);
    });

    it('чтение ленты не гасит непрочитанный ответ в треде, а чтение треда — гасит', async () => {
      const res = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `ThreadReadIso ${fx.runId}`, memberIds: [bob.id] },
        key: `n1624-thr-conv-${fx.runId}`,
      });
      expect(res.status).toBe(201);
      const conversationId = ((await res.json()) as { id: string }).id;

      const root = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'корневой пост' },
          key: `n1624-thr-root-${fx.runId}`,
        })
      ).json()) as { id: string; seq: number };
      await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: 'подписываюсь на тред', threadRootId: root.id },
        key: `n1624-thr-bob-${fx.runId}`,
      });
      const reply = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'ответ в треде для Боба', threadRootId: root.id },
          key: `n1624-thr-reply-${fx.runId}`,
        })
      ).json()) as { id: string; seq: number };
      const tail = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'новое в ленте' },
          key: `n1624-thr-tail-${fx.runId}`,
        })
      ).json()) as { id: string; seq: number };
      await runPipeline();

      // Чтение ленты не гасит уведомление треда.
      const readFeed = await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/read`, {
        body: { upToSeq: tail.seq },
        key: `n1624-thr-read-feed-${fx.runId}`,
      });
      expect(readFeed.status).toBe(200);
      await runPipeline();

      const unreadAfterFeed = await prisma.notification.count({
        where: { userId: bob.id, conversationId, messageId: reply.id, readAt: null },
      });
      expect(unreadAfterFeed).toBe(1);

      // Чтение треда гасит уведомление треда.
      const readThread = await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/read`, {
        body: { upToSeq: reply.seq, threadRootId: root.id },
        key: `n1624-thr-read-thread-${fx.runId}`,
      });
      expect(readThread.status).toBe(200);
      await runPipeline();

      const unreadAfterThread = await prisma.notification.count({
        where: { userId: bob.id, conversationId, messageId: reply.id, readAt: null },
      });
      expect(unreadAfterThread).toBe(0);
    });

    it('громкая правка в личке поднимает серый счётчик unread.normal (не unread.important)', async () => {
      const conversationId = await directId(alice, bob);
      const sent = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'личное для проверки серого счётчика' },
          key: `n1624-dm-send-${fx.runId}`,
        })
      ).json()) as { id: string; seq: number };

      const read = await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/read`, {
        body: { upToSeq: sent.seq },
        key: `n1624-dm-read-${fx.runId}`,
      });
      expect(read.status).toBe(200);

      await fx.api(alice, 'PATCH', `/chat/conversations/${conversationId}/messages/${sent.id}`, {
        body: { text: 'тихая правка в личке' },
        key: `n1624-dm-silent-${fx.runId}`,
      });
      const convSilent = (await (
        await fx.api(bob, 'GET', `/chat/conversations/${conversationId}`)
      ).json()) as {
        unreadCount: number;
        unread: { urgent: number; important: number; normal: number; quiet: number };
      };
      expect(convSilent.unreadCount).toBe(0);
      expect(convSilent.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });

      await fx.api(alice, 'PATCH', `/chat/conversations/${conversationId}/messages/${sent.id}`, {
        body: { text: 'важная правка в личке', notifyReaders: true },
        key: `n1624-dm-loud-${fx.runId}`,
      });
      const convLoud = (await (
        await fx.api(bob, 'GET', `/chat/conversations/${conversationId}`)
      ).json()) as {
        unreadCount: number;
        unread: { urgent: number; important: number; normal: number; quiet: number };
      };
      expect(convLoud.unreadCount).toBe(1);
      expect(convLoud.unread).toEqual({ urgent: 0, important: 0, normal: 1, quiet: 0 });
    });
  },
);
