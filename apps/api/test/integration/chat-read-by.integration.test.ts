import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  conversationListItemSchema,
  messageSchema,
  paginatedSchema,
  type ChatMessage,
  type Paginated,
} from '@nodus/contracts';

import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Прочитанность по первому прочитавшему (#102, #1569):
 * readAt — момент ПЕРВОГО прочитавшего своих сообщений (не «все прочли»);
 * readBy — единый список прочитавших для всех участников группового чата
 * (включая самого зрителя и неписавших участников, исключая автора сообщения),
 * в личном чате (`direct`) readBy чужих сообщений остаётся пустым.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'chat: readBy/readAt первый прочитавший (integration)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob' | 'carol' | 'dave' | 'eve' | 'frank'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let carol: ChatUser;
    let conversationId: string;

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob', 'carol', 'dave', 'eve', 'frank']);
      ({ alice, bob, carol } = fx.users);
      const res = await fx.api(alice, 'POST', '/chat/conversations', {
        body: {
          type: 'group',
          title: `ReadBy ${fx.runId}`,
          memberIds: [bob.id, carol.id, fx.users.dave.id, fx.users.eve.id, fx.users.frank.id],
        },
      });
      expect(res.status).toBe(201); // 6 участников: автор + 5
      conversationId = ((await res.json()) as { id: string }).id;
    }, 120_000);

    afterAll(async () => {
      await fx?.cleanup();
    });

    async function list(user: ChatUser): Promise<ChatMessage[]> {
      const res = await fx.api(user, 'GET', `/chat/conversations/${conversationId}/messages`);
      expect(res.status).toBe(200);
      return paginatedSchema(messageSchema).parse(await res.json()).items;
    }

    let sendSeq = 0;

    async function send(text: string): Promise<ChatMessage> {
      sendSeq += 1; // ключ идемпотентности — ASCII (заголовок не принимает кириллицу)
      const res = await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text },
        key: `readby-${fx.runId}-${sendSeq}`,
      });
      expect(res.status).toBe(201);
      return messageSchema.parse(await res.json());
    }

    let readSeq = 0;

    /** Квитанция просмотров (#102 р.2): GET ленты курсор НЕ двигает. */
    async function readAs(user: ChatUser, upToSeq: number): Promise<void> {
      readSeq += 1;
      const res = await fx.api(user, 'POST', `/chat/conversations/${conversationId}/read`, {
        body: { upToSeq },
        key: `readby-${fx.runId}-r${readSeq}`,
      });
      expect(res.status).toBe(200);
    }

    it('1 из 6 прочитал → readAt != null, readBy = [первый]; список растёт', async () => {
      const sent = await send('пост для readBy');
      expect(sent.readAt).toBeNull();
      expect(sent.readBy).toEqual([]); // отправка — ещё никто не прочитал

      await list(alice); // автор открывал — не влияет на readBy своих
      let own = (await list(alice)).find((m) => m.id === sent.id)!;
      expect(own.readAt).toBeNull();
      expect(own.readBy).toEqual([]);

      await readAs(bob, sent.seq); // ПЕРВЫЙ просмотрел
      own = (await list(alice)).find((m) => m.id === sent.id)!;
      expect(own.readAt).not.toBeNull(); // галочка сразу (критерий #102)
      expect(own.readBy.map((r) => r.id)).toEqual([bob.id]);

      await readAs(carol, sent.seq); // второй просмотрел — счётчик растёт
      own = (await list(alice)).find((m) => m.id === sent.id)!;
      expect(own.readBy.map((r) => r.id)).toEqual([bob.id, carol.id]); // по времени прочтения

      // В групповом чате ВСЕ участники (и прочитавшая carol, и неписавший/нечитавший dave)
      // видят один и тот же список readBy для чужого сообщения alice (но readAt остаётся null, #1569).
      const asCarol = (await list(carol)).find((m) => m.id === sent.id)!;
      expect(asCarol.readAt).toBeNull();
      expect(asCarol.readBy.map((r) => r.id)).toEqual([bob.id, carol.id]);

      const asDave = (await list(fx.users.dave)).find((m) => m.id === sent.id)!;
      expect(asDave.readAt).toBeNull();
      expect(asDave.readBy.map((r) => r.id)).toEqual([bob.id, carol.id]);
    });

    it('в личном чате (direct) readBy чужого сообщения остаётся пустым (#1569)', async () => {
      const dmRes = await fx.api(alice, 'POST', `/chat/conversations/direct/${bob.id}`);
      expect([200, 201]).toContain(dmRes.status);
      const dmId = ((await dmRes.json()) as { id: string }).id;

      const sentRes = await fx.api(alice, 'POST', `/chat/conversations/${dmId}/messages`, {
        body: { text: 'личное сообщение' },
        key: `readby-dm-${fx.runId}-1`,
      });
      expect(sentRes.status).toBe(201);
      const dmMsg = messageSchema.parse(await sentRes.json());

      const readRes = await fx.api(bob, 'POST', `/chat/conversations/${dmId}/read`, {
        body: { upToSeq: dmMsg.seq },
        key: `readby-dm-${fx.runId}-r1`,
      });
      expect(readRes.status).toBe(200);

      const aliceList = paginatedSchema(messageSchema).parse(
        await (await fx.api(alice, 'GET', `/chat/conversations/${dmId}/messages`)).json(),
      ).items;
      const bobList = paginatedSchema(messageSchema).parse(
        await (await fx.api(bob, 'GET', `/chat/conversations/${dmId}/messages`)).json(),
      ).items;
      expect(aliceList.find((m) => m.id === dmMsg.id)?.readBy.map((r) => r.id)).toEqual([bob.id]);
      expect(bobList.find((m) => m.id === dmMsg.id)?.readBy).toEqual([]);
    });

    it('тихая правка сохраняет прочитавших, а громкая (notifyReaders) исключает до перечитывания (#1624)', async () => {
      const sent = await send('правка readBy');
      await readAs(bob, sent.seq); // прочитал до правки
      let own = (await list(alice)).find((m) => m.id === sent.id)!;
      expect(own.readBy.map((r) => r.id)).toEqual([bob.id]);

      // Тихая правка по умолчанию не сбрасывает галочки прочтения.
      const silentPatch = await fx.api(
        alice,
        'PATCH',
        `/chat/conversations/${conversationId}/messages/${sent.id}`,
        {
          body: { text: 'правка readBy (тихая опечатка)' },
        },
      );
      expect(silentPatch.status).toBe(200);

      own = (await list(alice)).find((m) => m.id === sent.id)!;
      expect(own.readAt).not.toBeNull();
      expect(own.readBy.map((r) => r.id)).toEqual([bob.id]);

      // Громкая правка (notifyReaders: true) сбрасывает readAt/readBy до повторного прочтения.
      const loudPatch = await fx.api(
        alice,
        'PATCH',
        `/chat/conversations/${conversationId}/messages/${sent.id}`,
        {
          body: { text: 'правка readBy (важное изменение)', notifyReaders: true },
        },
      );
      expect(loudPatch.status).toBe(200);

      own = (await list(alice)).find((m) => m.id === sent.id)!;
      expect(own.readAt).toBeNull(); // «повторный пуш прочитавшим» (#41, #1624)
      expect(own.readBy).toEqual([]);

      await readAs(carol, sent.seq); // перечитал после громкой правки → единственный прочитавший
      own = (await list(alice)).find((m) => m.id === sent.id)!;
      expect(own.readBy.map((r) => r.id)).toEqual([carol.id]);
    });

    it('conversationListItemSchema совместим (readBy в lastMessage не ломает список)', async () => {
      const res = await fx.api(alice, 'GET', '/chat/conversations?limit=100');
      expect(res.status).toBe(200);
      const page = paginatedSchema(conversationListItemSchema).parse(
        await res.json(),
      ) as Paginated<unknown>;
      expect(page.items.some((c) => (c as { id: string }).id === conversationId)).toBe(true);
    });
  },
);
