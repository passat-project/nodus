import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  storageFilesResponseSchema,
  storageOverviewResponseSchema,
  storageTrashResponseSchema,
} from '@nodus/contracts';

import { StorageUsageRegistry } from '../../src/core/ports/storage-usage.registry.js';
import { FilesTrashPurgeSweeper } from '../../src/modules/files/storage/files-trash-purge.sweeper.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import {
  issueStorageAdmins,
  seedTestLettersWithFiles,
  uploadChatAttachment,
} from './storage-admin.fixtures.js';

/**
 * Интеграционный тест + бут-гейт вкладки «Настройки портала → Хранилище» (#1238):
 * - бут AppModule с 6 контрибьюторами StorageUsageRegistry;
 * - RBAC 403 для обычного сотрудника, 200 для portal.settings.manage;
 * - метаданные без URL контента, защита официальных писем (409 STORAGE_FILE_PROTECTED),
 *   фильтрация конфиденциальных писем по correspondence.view_confidential;
 * - перенос в 30-дневную корзину + заглушка `purged: true` в чате → восстановление;
 * - ночной уборщик корзины и фикс утечки F1.
 */
describe.skipIf(!process.env.DATABASE_URL || !process.env.STORAGE_ACCESS_KEY)(
  'storage-admin: мониторинг, корзина 30д, защита писем и фикс утечек (integration, #1238)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let adminNoConf: ChatUser;
    let adminWithConf: ChatUser;
    const createdFileIds: string[] = [];
    const createdLetterIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob']);
      ({ alice, bob } = fx.users);
      ({ adminNoConf, adminWithConf } = await issueStorageAdmins(fx, alice));
    }, 120_000);

    afterAll(async () => {
      if (!fx) return;
      try {
        await fx.quiesce();
        if (createdLetterIds.length > 0) {
          await fx.prisma.letterAttachment.deleteMany({
            where: { letterId: { in: createdLetterIds } },
          });
          await fx.prisma.letter.deleteMany({ where: { id: { in: createdLetterIds } } });
        }
        if (createdFileIds.length > 0) {
          await fx.prisma.fileObject.deleteMany({ where: { id: { in: createdFileIds } } });
        }
        await fx.prisma.messageAttachment.deleteMany({
          where: { ownerId: { in: [alice.id, bob.id] } },
        });
        await fx.prisma.fileObject.deleteMany({
          where: { ownerId: { in: [alice.id, bob.id] } },
        });
      } finally {
        await fx.cleanup();
      }
    });

    it('бут AppModule: StorageUsageRegistry обнаружил все 6 контрибьюторов', () => {
      const registry = fx.app.get(StorageUsageRegistry);
      const sources = registry
        .contributors()
        .map((c) => c.storageUsageSource)
        .sort();
      expect(sources).toEqual(['chat', 'correspondence', 'directory', 'kb', 'reports', 'views']);
    });

    it('RBAC: обычный сотрудник получает 403 на /admin/storage/*', async () => {
      const res = await fx.api(bob, 'GET', '/admin/storage/overview');
      expect(res.status).toBe(403);
    });

    it('личный чат → reindex → метаданные без URL → корзина → заглушка чата → восстановление → purge', async () => {
      const convRes = await fx.api(alice, 'POST', `/chat/conversations/direct/${bob.id}`);
      expect([200, 201]).toContain(convRes.status);
      const conv = (await convRes.json()) as { id: string };

      const payload = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
      const attachmentId = await uploadChatAttachment(
        fx,
        alice,
        `Облёт_${fx.runId}.mp4`,
        payload,
        createdFileIds,
      );

      const sendRes = await fx.api(alice, 'POST', `/chat/conversations/${conv.id}/messages`, {
        body: { text: 'Видео со стройки', attachmentIds: [attachmentId] },
      });
      expect(sendRes.status).toBe(201);
      const sent = (await sendRes.json()) as { id: string; attachments: Array<{ fileId: string }> };
      const fileId = sent.attachments[0]!.fileId;

      expect((await fx.api(adminNoConf, 'POST', '/admin/storage/reindex')).status).toBe(200);

      const ovRes = await fx.api(adminNoConf, 'GET', '/admin/storage/overview');
      expect(ovRes.status).toBe(200);
      expect(
        storageOverviewResponseSchema.parse(await ovRes.json()).database.totalBytes,
      ).toBeGreaterThan(0);

      const filesRes = await fx.api(
        adminNoConf,
        'GET',
        `/admin/storage/files?q=${encodeURIComponent(`Облёт_${fx.runId}`)}`,
      );
      expect(filesRes.status).toBe(200);
      const filesRaw = (await filesRes.json()) as { items: Array<Record<string, unknown>> };
      expect(filesRaw.items).toHaveLength(1);
      expect(filesRaw.items[0]).not.toHaveProperty('url');
      expect(filesRaw.items[0]).not.toHaveProperty('thumbnailUrl');
      const filesPage = storageFilesResponseSchema.parse(filesRaw);
      expect(filesPage.items[0]!.source).toBe('direct_chat');
      expect(filesPage.items[0]!.locked).toBe(false);

      expect(
        (
          await fx.api(adminNoConf, 'POST', '/admin/storage/files/trash', {
            body: { ids: [fileId] },
          })
        ).status,
      ).toBe(200);

      const feed = (await (
        await fx.api(alice, 'GET', `/chat/conversations/${conv.id}/messages`)
      ).json()) as {
        items: Array<{ id: string; attachments: Array<{ purged?: boolean; url: string }> }>;
      };
      const targetMsg = feed.items.find((m) => m.id === sent.id);
      expect(targetMsg?.attachments[0]?.purged).toBe(true);
      expect(targetMsg?.attachments[0]?.url).toBe('');

      const listTrashRes = await fx.api(
        adminNoConf,
        'GET',
        `/admin/storage/trash?q=${encodeURIComponent(`Облёт_${fx.runId}`)}`,
      );
      const trashPage = storageTrashResponseSchema.parse(await listTrashRes.json());
      expect(trashPage.items[0]?.id).toBe(fileId);
      expect(trashPage.items[0]?.daysLeft).toBeGreaterThanOrEqual(29);

      expect(
        (
          await fx.api(adminNoConf, 'POST', '/admin/storage/trash/restore', {
            body: { ids: [fileId] },
          })
        ).status,
      ).toBe(200);
      const feedAfterRestore = (await (
        await fx.api(alice, 'GET', `/chat/conversations/${conv.id}/messages`)
      ).json()) as {
        items: Array<{ id: string; attachments: Array<{ purged?: boolean; url: string }> }>;
      };
      const restoredMsg = feedAfterRestore.items.find((m) => m.id === sent.id);
      expect(restoredMsg?.attachments[0]?.purged).toBeUndefined();
      expect(restoredMsg?.attachments[0]?.url).toContain('/api/v1/files/');

      // Фикс утечки F1: удаление сообщения переносит непривязанное вложение в 30-дневную корзину.
      const delRes = await fx.api(
        alice,
        'DELETE',
        `/chat/conversations/${conv.id}/messages/${sent.id}`,
      );
      expect([200, 204]).toContain(delRes.status);
      const foAfterDel = await fx.prisma.fileObject.findUnique({ where: { id: fileId } });
      expect(foAfterDel?.deletedAt).not.toBeNull();
      expect(foAfterDel?.deletedReason).toBe('chat_message_deleted');

      expect(
        (
          await fx.api(adminNoConf, 'POST', '/admin/storage/trash/purge', {
            body: { ids: [fileId] },
          })
        ).status,
      ).toBe(200);
      expect(await fx.prisma.fileObject.findUnique({ where: { id: fileId } })).toBeNull();
    }, 60_000);

    it('официальное письмо защищено 409 STORAGE_FILE_PROTECTED, конфиденциальное скрыто без права', async () => {
      const { regularFileId } = await seedTestLettersWithFiles(
        fx,
        alice.id,
        createdFileIds,
        createdLetterIds,
      );
      await fx.api(adminWithConf, 'POST', '/admin/storage/reindex');

      const lockRes = await fx.api(adminWithConf, 'POST', '/admin/storage/files/trash', {
        body: { ids: [regularFileId] },
      });
      expect(lockRes.status).toBe(409);
      expect(((await lockRes.json()) as { code: string }).code).toBe(
        ErrorCode.STORAGE_FILE_PROTECTED,
      );

      const noConfRes = await fx.api(
        adminNoConf,
        'GET',
        `/admin/storage/files?q=${encodeURIComponent(`Письмо_секрет_${fx.runId}`)}`,
      );
      expect(storageFilesResponseSchema.parse(await noConfRes.json()).items).toHaveLength(0);

      const withConfRes = await fx.api(
        adminWithConf,
        'GET',
        `/admin/storage/files?q=${encodeURIComponent(`Письмо_секрет_${fx.runId}`)}`,
      );
      const withConfData = storageFilesResponseSchema.parse(await withConfRes.json());
      expect(withConfData.items).toHaveLength(1);
      expect(withConfData.items[0]?.locked).toBe(true);
    }, 60_000);

    it('ночной уборщик FilesTrashPurgeSweeper удаляет файлы старше 30 дней и не трогает свежие', async () => {
      const oldId = randomUUID();
      const freshId = randomUUID();
      createdFileIds.push(oldId, freshId);
      await fx.prisma.fileObject.createMany({
        data: [
          {
            id: oldId,
            ownerId: alice.id,
            bucket: 'nodus',
            key: `files/${oldId}`,
            name: `old-trash-${fx.runId}.bin`,
            mime: 'application/octet-stream',
            size: 1024,
            deletedAt: new Date(Date.now() - 35 * 86_400_000),
            deletedReason: 'admin_cleanup',
          },
          {
            id: freshId,
            ownerId: alice.id,
            bucket: 'nodus',
            key: `files/${freshId}`,
            name: `fresh-trash-${fx.runId}.bin`,
            mime: 'application/octet-stream',
            size: 1024,
            deletedAt: new Date(Date.now() - 5 * 86_400_000),
            deletedReason: 'admin_cleanup',
          },
        ],
      });

      await fx.app.get(FilesTrashPurgeSweeper).sweepOnce(30);
      expect(await fx.prisma.fileObject.findUnique({ where: { id: oldId } })).toBeNull();
      expect(await fx.prisma.fileObject.findUnique({ where: { id: freshId } })).not.toBeNull();
    }, 60_000);
  },
);
