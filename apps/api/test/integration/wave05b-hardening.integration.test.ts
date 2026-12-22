import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  PORTAL_SETTINGS_EVENTS,
  type DashboardDocument,
} from '@nodus/contracts';

import { TransactionRunner } from '../../src/core/database/transaction-runner.js';
import type { PrismaService } from '../../src/core/database/prisma.service.js';
import { EventBus } from '../../src/core/events/event-bus.js';
import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { CounterpartiesRepository } from '../../src/modules/crm/counterparties/counterparties.repository.js';
import { HomeMediaFileAccessContributor } from '../../src/modules/home/home-media-file-access.provider.js';
import { WebPushRepository } from '../../src/modules/notifications/web-push.repository.js';
import { PortalSettingsService } from '../../src/modules/portal-settings/portal-settings.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { dispatchOwnEvent, eventIdOf } from './outbox-test-utils.js';

/**
 * Интеграционные регрессионные проверки Прохода A Волны 5B на PostgreSQL:
 * - W14-05: привязка `push_subscriptions.session_id` и адресный отзыв по `USER_SESSION_REVOKED`;
 * - W14-03: очистка `source_type = 'letter'` при снятии участника;
 * - W14-09: `findSimilar` без вытеснения контрагентов без УНП (`COALESCE`);
 * - W14-11: `HomeMediaFileAccessContributor` не открывает удалённый файл Главной постороннему.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'wave05b hardening (notifications, web push, crm, home — integration)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let dispatcher: EventDispatcher;
    let prisma: PrismaService;

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob']);
      ({ alice, bob } = fx.users);
      dispatcher = fx.app.get(EventDispatcher);
      prisma = fx.prisma;
    }, 120_000);

    afterAll(async () => {
      await fx?.cleanup();
    });

    it('W14-05: USER_SESSION_REVOKED отзывает только push-подписки отозванной сессии', async () => {
      const pushRepo = fx.app.get(WebPushRepository);
      const txRunner = fx.app.get(TransactionRunner);
      const eventBus = fx.app.get(EventBus);

      const sessionA = randomUUID();
      const sessionB = randomUUID();
      const epA = `https://fcm.googleapis.com/fcm/send/w5b-${fx.runId}-a`;
      const epB = `https://fcm.googleapis.com/fcm/send/w5b-${fx.runId}-b`;

      await pushRepo.upsert(alice.id, {
        endpoint: epA,
        p256dh: 'p256dh-a',
        auth: 'auth-a',
        userAgent: 'Device A',
        sessionId: sessionA,
      });
      await pushRepo.upsert(alice.id, {
        endpoint: epB,
        p256dh: 'p256dh-b',
        auth: 'auth-b',
        userAgent: 'Device B',
        sessionId: sessionB,
      });

      await txRunner.run(async (tx) => {
        await eventBus.emit(
          tx,
          DIRECTORY_EVENTS.USER_SESSION_REVOKED,
          { userId: alice.id, sessionId: sessionA },
          { actorId: alice.id, aggregateType: 'user', aggregateId: alice.id },
        );
      });
      const eventId = await eventIdOf(prisma, {
        type: DIRECTORY_EVENTS.USER_SESSION_REVOKED,
        aggregateId: alice.id,
      });
      await dispatchOwnEvent(dispatcher, prisma, eventId);

      const remaining = await pushRepo.listByUserId(alice.id);
      const endpoints = remaining.map((row) => row.endpoint);
      expect(endpoints).not.toContain(epA);
      expect(endpoints).toContain(epB);

      await pushRepo.deleteAllByUserId(alice.id);
    });

    it('W14-03: LETTER_PARTICIPANTS_CHANGED (removed) очищает уведомления письма у снятого сотрудника', async () => {
      const txRunner = fx.app.get(TransactionRunner);
      const eventBus = fx.app.get(EventBus);
      const letterId = randomUUID();

      await prisma.notification.create({
        data: {
          userId: bob.id,
          priority: 'high',
          kind: 'letter.observer_added',
          sourceType: 'letter',
          sourceId: letterId,
          sourceSeq: 0n,
          preview: 'W14-03 test',
          eventId: randomUUID(),
        },
      });

      await txRunner.run(async (tx) => {
        await eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
          { letterId, added: [], removed: [bob.id], role: 'observer' },
          { actorId: alice.id, aggregateType: 'letter', aggregateId: letterId },
        );
      });
      const eventId = await eventIdOf(prisma, {
        type: CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
        aggregateId: letterId,
      });
      await dispatchOwnEvent(dispatcher, prisma, eventId);

      const left = await prisma.notification.count({
        where: { userId: bob.id, sourceType: 'letter', sourceId: letterId },
      });
      expect(left).toBe(0);
    });

    it('W14-09: findSimilar не вытесняет контрагентов без УНП при поиске только по имени', async () => {
      const cpRepo = fx.app.get(CounterpartiesRepository);
      const tag = `Зодиак${fx.runId.slice(0, 6)}`;
      const createdIds: string[] = [];
      try {
        const noUnp = await prisma.counterparty.create({
          data: { shortName: `ООО ${tag}`, fullName: `Общество ${tag}`, unp: null },
        });
        createdIds.push(noUnp.id);

        for (let i = 0; i < 6; i += 1) {
          const withUnp = await prisma.counterparty.create({
            data: {
              shortName: `ЗАО ${tag} Партнёр ${i}`,
              fullName: `Закрытое общество ${tag} ${i}`,
              unp: String(800000000 + Math.floor(Math.random() * 99999999)),
            },
          });
          createdIds.push(withUnp.id);
        }

        const results = await cpRepo.findSimilar({
          unp: null,
          name: `ооо ${tag.toLowerCase()}`,
          threshold: 0.25,
          limit: 5,
        });
        expect(results.some((row) => row.id === noUnp.id)).toBe(true);
        expect(results[0]?.id).toBe(noUnp.id);
      } finally {
        await prisma.counterparty.deleteMany({ where: { id: { in: createdIds } } });
      }
    });

    it('W14-11: HomeMediaFileAccessContributor закрывает удалённый файл Главной для другого сотрудника', async () => {
      const contributor = fx.app.get(HomeMediaFileAccessContributor);
      const publishedFileId = randomUUID();
      const orphanFileId = randomUUID();
      const prevDash = await prisma.dashboard.findUnique({
        where: { scope_scopeId: { scope: 'home', scopeId: 'default' } },
      });

      const doc: DashboardDocument = {
        schemaVersion: 2,
        layoutSettings: { widthMode: 'standard' },
        defaults: { period: '30d' },
        globalFilters: [],
        pages: [
          {
            id: 'main',
            title: 'Главная',
            widgets: [
              {
                id: 'w-media',
                kind: 'media',
                title: 'Баннер',
                layout: { x: 0, y: 0, w: 6, h: 4 },
                displayMode: 'single',
                items: [{ id: 'i-1', source: 'file', fileId: publishedFileId }],
              },
            ],
          },
        ],
      } as unknown as DashboardDocument;

      try {
        await prisma.dashboard.upsert({
          where: { scope_scopeId: { scope: 'home', scopeId: 'default' } },
          create: {
            scope: 'home',
            scopeId: 'default',
            schemaVersion: 2,
            revision: 1,
            document: doc as never,
            updatedBy: alice.id,
          },
          update: {
            document: doc as never,
            updatedBy: alice.id,
          },
        });
        await prisma.reportFile.createMany({
          data: [
            {
              ownerScope: 'home',
              ownerId: 'default',
              fileId: publishedFileId,
              uploadedById: alice.id,
            },
            {
              ownerScope: 'home',
              ownerId: 'default',
              fileId: orphanFileId,
              uploadedById: alice.id,
            },
          ],
          skipDuplicates: true,
        });

        expect(await contributor.check(publishedFileId, bob.id)).toMatchObject({ canView: true });
        expect(await contributor.check(orphanFileId, bob.id)).toBeNull();
        expect(await contributor.check(orphanFileId, alice.id)).toMatchObject({ canView: true });
      } finally {
        await prisma.reportFile.deleteMany({
          where: { fileId: { in: [publishedFileId, orphanFileId] } },
        });
        if (prevDash) {
          await prisma.dashboard.update({
            where: { id: prevDash.id },
            data: { document: prevDash.document as never, updatedBy: prevDash.updatedBy },
          });
        } else {
          await prisma.dashboard.deleteMany({
            where: { scope: 'home', scopeId: 'default' },
          });
        }
      }
    });

    it('W14-18: PortalSettingsService.putFileServers сохраняет список и пишет outbox-событие в PostgreSQL', async () => {
      const portalSettings = fx.app.get(PortalSettingsService);
      const before = await portalSettings.getFileServers();
      try {
        const res = await portalSettings.putFileServers(['\\\\FS01\\Share'], alice.id);
        expect(res.servers).toEqual(['\\\\FS01\\Share']);
        const emitted = await prisma.event.findFirst({
          where: { type: PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED, actorId: alice.id },
          orderBy: { createdAt: 'desc' },
        });
        expect(emitted).toBeTruthy();
        expect(emitted?.payload).toEqual({ count: 1 });
      } finally {
        await portalSettings.putFileServers(before.servers, alice.id);
      }
    });
  },
);
