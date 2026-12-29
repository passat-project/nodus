import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DOMAIN_EVENTS_STREAM,
  realtimeEnvelopeSchema,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { RedisStreamPublisher } from '../../src/core/events/redis-stream-publisher.js';
import { UrgentRepeatWorker } from '../../src/modules/notifications/urgent-repeat.worker.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { findNotificationEnvelopeInStream } from './helpers/notifications-stream.js';
import { quiesceOutbox } from './outbox-test-utils.js';

/**
 * Конвейер уведомлений #100 на живом стеке (Ф2-гейт): REST-отправка →
 * outbox `events` → EventDispatcher (журнал `notifications` + событие
 * dispatch_requested) → RedisStreamPublisher (общий стрим; консьюмер —
 * WS-gateway, маршрутизацию в user-комнату покрывает gateway/fanout.test).
 * Плюс: приоритеты (mention/direct/low/mute), urgent+лимит, повтор воркером,
 * стоп-условия, ack-аналитика, дедуп повтора события (D4), идемпотентность
 * журнал доставок (D6/C11), правка сообщения (#189).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'notifications: конвейер журнал+стрим (integration)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob' | 'carol'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let carol: ChatUser;
    let dispatcher: EventDispatcher;
    let publisher: RedisStreamPublisher;
    let urgentWorker: UrgentRepeatWorker;
    let prisma: PrismaService;
    const publishedIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob', 'carol']);
      ({ alice, bob, carol } = fx.users);
      dispatcher = fx.app.get(EventDispatcher);
      publisher = fx.app.get(RedisStreamPublisher);
      urgentWorker = fx.app.get(UrgentRepeatWorker);
      prisma = fx.app.get(PrismaService);
      // Все тесты набора крутят конвейер явно через `runPipeline()`: гасим фоновый
      // тикер outbox, чтобы он не разобрал `message_sent` до `POST /read` в #771.
      await quiesceOutbox(dispatcher);
      // По умолчанию (#2021) личка и обычные группы выключены в колокольчике (`bell: false`).
      // Включаем их для тестовых пользователей, чтобы проверить базовый конвейер журнала
      // для direct/group сообщений (дефолтную фильтрацию покрывает отдельный тест ниже).
      for (const user of [alice, bob, carol]) {
        const patch = await fx.api(user, 'PATCH', '/notifications/settings', {
          body: { categories: { direct: { bell: true }, groups: { bell: true } } },
        });
        expect(patch.status).toBe(200);
      }
    }, 120_000);

    afterAll(async () => {
      for (const id of publishedIds) {
        await fx?.redis.xdel(DOMAIN_EVENTS_STREAM, id);
      }
      await fx?.cleanup();
    });

    /** Прогнать конвейер ДО ТИШИНЫ (журнал → будило → журнал доставок):
     *  раунды диспетчер+издатель, пока в outbox есть неразобранное или
     *  неопубликованное (событие порождает событие). Фиксированные «два
     *  раунда» флакали под нагрузкой: хвост чужих событий в батче или
     *  фоновый тикер отодвигали событие второго порядка за последний раунд
     *  (#358). Потолок раундов — страховка от ядовитого события в бэкоффе. */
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

    /** Найти в стриме первый envelope заданного notification-типа для user (#1278, #1281). */
    const findNotificationEnvelope = (type: string, userId: string, attempt?: number) =>
      findNotificationEnvelopeInStream(fx.redis, type, userId, attempt);

    async function listNotifications(user: ChatUser, query = ''): Promise<Response> {
      return fx.api(user, 'GET', `/notifications${query}`);
    }

    /** Find-or-create личной беседы (POST /direct/:userId, канон чата). */
    async function directId(user: ChatUser, peer: ChatUser): Promise<string> {
      const res = await fx.api(user, 'POST', `/chat/conversations/direct/${peer.id}`);
      expect([200, 201]).toContain(res.status);
      return ((await res.json()) as { id: string }).id;
    }

    it('A2/B2: упоминание — high упомянутому, medium — остальным; оба в стриме', async () => {
      const res = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `Notif ${fx.runId}`, memberIds: [bob.id, carol.id] },
      });
      expect(res.status).toBe(201);
      const conversationId = ((await res.json()) as { id: string }).id;

      // Упоминание ТОКЕНОМ (#176): `@[текст](user:id)` — привязка по id,
      // отображаемый текст свободный (старое exact-match по имени упразднено).
      await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: `@[Борис](user:${bob.id}), посмотри чертежи` },
        key: `notif-m-${fx.runId}`,
      });
      await runPipeline();

      const bobList = (await (await listNotifications(bob, '?filter=unread')).json()) as {
        items: Array<{ priority: string; kind: string; conversationId: string }>;
      };
      const mention = bobList.items.find((i) => i.conversationId === conversationId);
      expect(mention?.priority).toBe('high');
      expect(mention?.kind).toBe('chat.mention');

      const carolList = (await (await listNotifications(carol, '?filter=unread')).json()) as {
        items: Array<{ priority: string; conversationId: string }>;
      };
      const carolHit = carolList.items.find((i) => i.conversationId === conversationId);
      expect(carolHit?.priority).toBe('medium');

      const envelope = await findNotificationEnvelope('notification.dispatch_requested', bob.id);
      expect(envelope).not.toBeNull();
      publishedIds.push(envelope!.id);

      // #1278: 2 получателя (Bob + Carol) ушли одним пакетным событием `notification.dispatch_batch`,
      // а в `notification_deliveries` (D6/C11) первичная ws-доставка записана обоим.
      const batchEvents = await prisma.event.count({
        where: { type: 'notification.dispatch_batch', actorId: alice.id },
      });
      expect(batchEvents).toBeGreaterThanOrEqual(1);

      // D6/C11: журнал доставок фиксирует канал ws.
      const notifId = (envelope!.envelope.payload as { snapshot: { notificationId: string } })
        .snapshot.notificationId;
      const deliveries = (await (
        await fx.api(bob, 'GET', `/notifications/${notifId}/deliveries`)
      ).json()) as { items: Array<{ channel: string; attempt: number }> };
      expect(deliveries.items.some((d) => d.channel === 'ws' && d.attempt === 0)).toBe(true);
    });

    it('#224 «Все»: пинг всем участникам с приоритетом упоминания; превью без разметки', async () => {
      const res = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `All ${fx.runId}`, memberIds: [bob.id, carol.id] },
      });
      expect(res.status).toBe(201);
      const conversationId = ((await res.json()) as { id: string }).id;
      await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: '@[Все](user:all) — планёрка в 15:00' },
        key: `notif-all-${fx.runId}`,
      });
      await runPipeline();

      // Оба участника (кроме автора) получают упоминание — HIGH, не low
      // пост группы: «Все» поднимает приоритет обычного сообщения (#224).
      for (const member of [bob, carol]) {
        const list = (await (await listNotifications(member, '?filter=unread')).json()) as {
          items: Array<{ priority: string; kind: string; conversationId: string; preview: string }>;
        };
        const hit = list.items.find((i) => i.conversationId === conversationId);
        expect(hit?.priority).toBe('high');
        expect(hit?.kind).toBe('chat.mention');
        // Превью — стрипнутый текст: без сырой разметки токенов (#224).
        expect(hit?.preview).toContain('Все');
        expect(hit?.preview).not.toContain('@[');
        expect(hit?.preview).not.toContain('user:');
      }
    });

    it('B9/B1: автору — ничего; получателю direct — high', async () => {
      const conversationId = await directId(bob, alice);
      await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: 'личное без упоминания' },
        key: `notif-d-${fx.runId}`,
      });
      await runPipeline();

      const bobList = (await (await listNotifications(bob, '?filter=unread')).json()) as {
        items: Array<{ conversationId: string }>;
      };
      expect(bobList.items.some((i) => i.conversationId === conversationId)).toBe(false);

      const aliceList = (await (await listNotifications(alice, '?filter=attention')).json()) as {
        items: Array<{ priority: string; kind: string; conversationId: string }>;
      };
      const direct = aliceList.items.find((i) => i.conversationId === conversationId);
      expect(direct?.priority).toBe('high');
      expect(direct?.kind).toBe('chat.direct_message');
    });

    it('#189/#1624: правка с notifyReaders=true — medium прочитавшему (не редактору)', async () => {
      const conversationId = await directId(bob, alice);
      const message = (await (
        await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'исходный текст правки' },
          key: `notif-e-${fx.runId}`,
        })
      ).json()) as { id: string; seq: number };
      await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/read`, {
        body: { upToSeq: message.seq },
        key: `notif-e-read-${fx.runId}`,
      });

      await fx.api(bob, 'PATCH', `/chat/conversations/${conversationId}/messages/${message.id}`, {
        body: { text: 'исправленный текст правки', notifyReaders: true },
        key: `notif-edit-${fx.runId}`,
      });
      await runPipeline();

      const aliceList = (await (await listNotifications(alice, '?filter=unread')).json()) as {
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
      expect(edited?.preview).toBe('исправленный текст правки');

      const bobList = (await (await listNotifications(bob, '?filter=unread&limit=100')).json()) as {
        items: Array<{ kind: string; conversationId: string }>;
      };
      expect(
        bobList.items.some(
          (i) => i.conversationId === conversationId && i.kind === 'chat.message_edited',
        ),
      ).toBe(false);
    });

    it('C1/C2/C3: срочное — urgent + повтор воркером + стоп реакцией', async () => {
      const conversationId = await directId(alice, bob);
      const message = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'Срочно: выезд на объект сегодня', urgent: true },
          key: `notif-u-${fx.runId}`,
        })
      ).json()) as { id: string };

      await runPipeline();

      const bobList = (await (await listNotifications(bob, '?filter=attention')).json()) as {
        items: Array<{ id: string; priority: string; kind: string; urgentText: string | null }>;
      };
      const urgent = bobList.items.find((i) => i.kind === 'urgent.message');
      expect(urgent?.priority).toBe('urgent');
      expect(urgent?.urgentText).toContain('Срочно');

      // Повтор: воркер проверяет стоп-условия → эмит attempt>=1 + deliveries repeat.
      const outcome = await urgentWorker.remind(urgent!.id);
      expect(outcome).toBe('sent');
      await runPipeline();
      const repeatEnvelope = await findNotificationEnvelope(
        'notification.dispatch_requested',
        bob.id,
        1,
      );
      expect(repeatEnvelope).not.toBeNull();
      publishedIds.push(repeatEnvelope!.id);
      const deliveries = (await (
        await fx.api(bob, 'GET', `/notifications/${urgent!.id}/deliveries`)
      ).json()) as { items: Array<{ channel: string; attempt: number }> };
      expect(deliveries.items.some((d) => d.channel === 'repeat' && d.attempt >= 1)).toBe(true);

      // C3: реакция получателя останавливает повторы (равноценно прочтению).
      await fx.api(
        bob,
        'POST',
        `/chat/conversations/${conversationId}/messages/${message.id}/reactions`,
        {
          body: { emoji: '👍' },
          key: `notif-r-${fx.runId}`,
        },
      );
      await runPipeline();
      const afterReaction = await urgentWorker.remind(urgent!.id);
      expect(afterReaction).toBe('stop');
    });

    it('C5: лимит срочных — четвёртая за сутки отклоняется', async () => {
      const conversationId = await directId(carol, bob);
      for (let i = 0; i < 3; i += 1) {
        const sent = await fx.api(carol, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: `срочное ${i}`, urgent: true },
          key: `notif-l${i}-${fx.runId}`,
        });
        expect(sent.status).toBe(201);
      }
      const fourth = await fx.api(carol, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: 'срочное 3', urgent: true },
        key: `notif-l3-${fx.runId}`,
      });
      expect(fourth.status).toBe(409);
      expect(((await fourth.json()) as { code: string }).code).toBe('CHAT_URGENT_LIMIT_EXCEEDED');
    });

    it('#177 (ревизия 05.10): важное гасится прочтением — ack-API удалён', async () => {
      const conversationId = await directId(alice, bob);
      const message = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'Важно: ознакомьтесь с приказом', urgent: true },
          key: `notif-a-${fx.runId}`,
        })
      ).json()) as { id: string };
      await runPipeline();

      const bobList = (await (await listNotifications(bob, '?filter=attention')).json()) as {
        items: Array<{ id: string; kind: string }>;
      };
      const urgent = bobList.items.find((i) => i.kind === 'urgent.message');

      // Повтор важного поставлен (urgent-repeat — без ack-гейта, ревизия 05.10).
      expect(await urgentWorker.remind(urgent!.id)).toBe('sent');

      // Ack-эндпоинты удалены (ревизия 05.10) — 404.
      const ackGone = await fx.api(bob, 'POST', `/notifications/${urgent!.id}/ack`, {
        key: `notif-ack-${fx.runId}`,
      });
      expect(ackGone.status).toBe(404);
      const acksGone = await fx.api(alice, 'GET', `/notifications/urgent/${message.id}/acks`);
      expect(acksGone.status).toBe(404);

      // Прочтение гасит важное как обычное (read → повторы стоп).
      const read = await fx.api(bob, 'POST', `/notifications/${urgent!.id}/read`, {
        key: `notif-read-${fx.runId}`,
      });
      expect(read.status).toBe(200);
      await runPipeline();
      expect(await urgentWorker.remind(urgent!.id)).toBe('stop');
    });

    it('D4: повторная диспетчеризация события не плодит уведомления', async () => {
      // Раскрутить хвост до тишины (фон-тик диспетчера живёт в app — гонка).
      await runPipeline();
      const before = await prisma.notification.count({ where: { userId: bob.id } });
      await dispatcher.dispatchPending(); // повтор тех же событий
      await dispatcher.dispatchPending();
      const after = await prisma.notification.count({ where: { userId: bob.id } });
      expect(after).toBe(before);
    });

    it('B3: muted-беседа — высокий приоритет понижен до низкого', async () => {
      const conversationId = await directId(alice, carol);
      await fx.api(carol, 'PATCH', `/chat/conversations/${conversationId}`, {
        body: { muted: true },
      });
      await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: 'привет в замьюченном' },
        key: `notif-mute-${fx.runId}`,
      });
      await runPipeline();
      const carolList = (await (await listNotifications(carol, '?filter=unread')).json()) as {
        items: Array<{ priority: string; conversationId: string }>;
      };
      const hit = carolList.items.find((i) => i.conversationId === conversationId);
      expect(hit?.priority).toBe('low');
    });

    it('негатив: ack чужого уведомления — 404 (G3)', async () => {
      const res = await fx.api(
        carol,
        'POST',
        '/notifications/00000000-0000-4000-8000-00000000dead/ack',
        {
          key: `neg-ack-${fx.runId}`,
        },
      );
      expect(res.status).toBe(404);
    });

    it('негатив: deliveries чужого id — 404', async () => {
      const res = await fx.api(
        carol,
        'GET',
        '/notifications/00000000-0000-4000-8000-00000000dead/deliveries',
      );
      expect(res.status).toBe(404);
    });

    it('негатив: невалидный курсор — VALIDATION_FAILED', async () => {
      const res = await fx.api(bob, 'GET', '/notifications?cursor=abc');
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_FAILED');
    });

    it('негатив: упоминание несуществующего имени — уведомление только среднего приоритета (не high)', async () => {
      const res = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `Neg ${fx.runId}`, memberIds: [bob.id] },
      });
      const conversationId = ((await res.json()) as { id: string }).id;
      await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: '@НесуществующийПользователь, срочно' },
        key: `neg-mention-${fx.runId}`,
      });
      await runPipeline();
      const bobList = (await (await listNotifications(bob, '?filter=unread')).json()) as {
        items: Array<{ priority: string; kind: string; conversationId: string }>;
      };
      const hit = bobList.items.find((i) => i.conversationId === conversationId);
      expect(hit?.priority).toBe('medium');
      expect(hit?.kind).toBe('chat.group_message');
    });

    it('E3: read-one — открытие обычного гасит строку, журнал хранит', async () => {
      const conversationId = await directId(bob, alice);
      await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: 'прочитай меня открытием' },
        key: `ro-${fx.runId}`,
      });
      await runPipeline();
      const list = (await (await listNotifications(alice, '?filter=attention')).json()) as {
        items: Array<{ id: string; conversationId: string; readAt: string | null }>;
      };
      const target = list.items.find((i) => i.conversationId === conversationId);
      expect(target).toBeTruthy();
      const read = await fx.api(alice, 'POST', `/notifications/${target!.id}/read`, {
        key: `ro-ack-${fx.runId}`,
      });
      expect(read.status).toBe(200);
      expect(((await read.json()) as { readAt: string }).readAt).toBeTruthy();
      const after = (await (await listNotifications(alice, '?filter=attention')).json()) as {
        items: Array<{ id: string }>;
      };
      expect(after.items.some((i) => i.id === target!.id)).toBe(false);
      const all = (await (await listNotifications(alice, '?filter=all&limit=100')).json()) as {
        items: Array<{ id: string; readAt: string | null }>;
      };
      expect(all.items.some((i) => i.id === target!.id && i.readAt !== null)).toBe(true);
    });

    /** Найти envelope notification.read от чистки #267 по источнику: purge
     *  эмитит notificationIds = null (гашение по источнику), readOne — массив
     *  id; фильтр по null отсекает конверты ручного прочтения той же беседы. */
    async function findReadEnvelopeForSource(
      userId: string,
      sourceId: string,
    ): Promise<{ id: string; envelope: RealtimeEnvelope } | null> {
      let cursor = '-';
      for (;;) {
        const batch = (await fx.redis.xrange(DOMAIN_EVENTS_STREAM, cursor, '+', 'COUNT', 200)) as [
          string,
          string[],
        ][];
        if (batch.length === 0) return null;
        for (const [id, fields] of batch) {
          const raw = fields[fields.indexOf('envelope') + 1];
          if (!raw) continue;
          const envelope = realtimeEnvelopeSchema.parse(JSON.parse(raw));
          if (envelope.type !== 'notification.read') continue;
          const payload = envelope.payload as Record<string, unknown>;
          if (payload.userId !== userId || payload.sourceId !== sourceId) continue;
          if (payload.notificationIds !== null) continue;
          return { id, envelope };
        }
        const lastId = batch[batch.length - 1]![0];
        if (batch.length < 200) return null;
        cursor = `(${lastId}`;
      }
    }

    it('#267: удаление непрочитанного сообщения гасит уведомление получателя целиком', async () => {
      const conversationId = await directId(alice, bob);
      const message = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'сообщение, которое скоро исчезнет' },
          key: `notif-del-${fx.runId}`,
        })
      ).json()) as { id: string };
      await runPipeline();

      // Уведомление получателю висит непрочитанным (сценарий бага).
      const before = (await (await listNotifications(bob, '?filter=unread')).json()) as {
        items: Array<{ id: string; conversationId: string }>;
      };
      const target = before.items.find((i) => i.conversationId === conversationId);
      expect(target).toBeTruthy();

      // Автор удаляет до прочтения (ответов нет → бесследно, 204).
      const summaryBefore = (await (await fx.api(bob, 'GET', '/notifications/summary')).json()) as {
        attention: number;
      };
      const deleted = await fx.api(
        alice,
        'DELETE',
        `/chat/conversations/${conversationId}/messages/${message.id}`,
      );
      expect(deleted.status).toBe(204);
      await runPipeline();

      // Строка ушла из журнала целиком — и из непрочитанных, и из истории.
      const unreadAfter = (await (await listNotifications(bob, '?filter=unread')).json()) as {
        items: Array<{ id: string }>;
      };
      expect(unreadAfter.items.some((i) => i.id === target!.id)).toBe(false);
      const allAfter = (await (await listNotifications(bob, '?filter=all&limit=100')).json()) as {
        items: Array<{ id: string }>;
      };
      expect(allAfter.items.some((i) => i.id === target!.id)).toBe(false);

      // Сводка получателя минус ровно эта строка (бейдж падает).
      const summaryAfter = (await (await fx.api(bob, 'GET', '/notifications/summary')).json()) as {
        attention: number;
      };
      expect(summaryAfter.attention).toBe(summaryBefore.attention - 1);

      // Получателю прилетело notification.read (лента/бейдж — штатный синк).
      const readEnvelope = await findReadEnvelopeForSource(bob.id, conversationId);
      expect(readEnvelope).not.toBeNull();
      publishedIds.push(readEnvelope!.id);
    });

    it('#267: pack-guard — «опоздавшая» строка об удалённом сообщении не отдаётся (гонка порядка событий)', async () => {
      // Гонка: message_sent обработан ПОСЛЕ message_deleted — строка создана
      // пост-чистки и подписчик её больше не увидит. Моделируем прямой
      // вставкой журнала поверх уже удалённого сообщения.
      const conversationId = await directId(alice, bob);
      const message = (await (
        await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
          body: { text: 'жертва гонки' },
          key: `notif-race-${fx.runId}`,
        })
      ).json()) as { id: string };
      await fx.api(alice, 'DELETE', `/chat/conversations/${conversationId}/messages/${message.id}`);
      await runPipeline();

      const summaryBefore = (await (await fx.api(bob, 'GET', '/notifications/summary')).json()) as {
        attention: number;
      };
      await prisma.notification.create({
        data: {
          userId: bob.id,
          priority: 'high',
          kind: 'chat.direct_message',
          sourceType: 'conversation',
          sourceId: conversationId,
          sourceSeq: 1n,
          preview: 'жертва гонки',
          conversationId,
          messageId: message.id,
          eventId: randomUUID(),
        },
      });

      const unread = (await (await listNotifications(bob, '?filter=unread&limit=100')).json()) as {
        items: Array<{ messageId: string | null }>;
      };
      expect(unread.items.some((i) => i.messageId === message.id)).toBe(false);
      const summaryAfter = (await (await fx.api(bob, 'GET', '/notifications/summary')).json()) as {
        attention: number;
      };
      expect(summaryAfter.attention).toBe(summaryBefore.attention);
    });

    it('#771: прочитано до разбора message_sent — строка журнала не создаётся', async () => {
      const res = await fx.api(alice, 'POST', '/chat/conversations', {
        body: { type: 'group', title: `ReadBefore ${fx.runId}`, memberIds: [bob.id] },
        key: `notif-read-before-conv-${fx.runId}`,
      });
      expect(res.status).toBe(201);
      const conversationId = ((await res.json()) as { id: string }).id;

      const sent = await fx.api(alice, 'POST', `/chat/conversations/${conversationId}/messages`, {
        body: { text: 'прочитано раньше журнала' },
        key: `notif-read-before-msg-${fx.runId}`,
      });
      expect(sent.status).toBe(201);
      const message = (await sent.json()) as { id: string; seq: number };

      // Квитанция ДО прогона outbox: курсор беседы уже сдвинут, когда
      // message_sent.handler читает состав — read-before-journal.
      const read = await fx.api(bob, 'POST', `/chat/conversations/${conversationId}/read`, {
        body: { upToSeq: message.seq },
        key: `notif-read-before-read-${fx.runId}`,
      });
      expect(read.status).toBe(200);

      await runPipeline();

      const rows = await prisma.notification.count({
        where: { userId: bob.id, conversationId },
      });
      expect(rows).toBe(0);
    });
  },
);
