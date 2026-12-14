import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  storageFilesResponseSchema,
  storageFileUsagesResponseSchema,
  storageMutationResultSchema,
  storageOverviewResponseSchema,
  storageTrashResponseSchema,
} from '@nodus/contracts';

import { FILE_STORAGE } from '../../src/core/ports/file-storage.port.js';
import { StorageUsageRegistry } from '../../src/core/ports/storage-usage.registry.js';
import type { FileStorageProvider } from '../../src/modules/files/file-storage.provider.js';
import { FilesTrashPurgeSweeper } from '../../src/modules/files/storage/files-trash-purge.sweeper.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import {
  issueStorageAdmins,
  seedExpiredAndFreshTrash,
  seedTestLettersWithFiles,
  seedVersionedFileForPrune,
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
        const storage = fx.app.get<FileStorageProvider>(FILE_STORAGE);
        const ownerFiles = await fx.prisma.fileObject.findMany({
          where: { ownerId: { in: [alice.id, bob.id] } },
          select: { id: true },
        });
        const allIds = [...new Set([...createdFileIds, ...ownerFiles.map((f) => f.id)])];
        await fx.prisma.messageAttachment.deleteMany({
          where: { ownerId: { in: [alice.id, bob.id] } },
        });
        if (allIds.length > 0) {
          await storage.remove(allIds).catch(() => undefined);
        }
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
      expect(sources).toEqual(['chat', 'correspondence', 'directory', 'kb', 'report', 'views']);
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
      const { oldId, freshId } = await seedExpiredAndFreshTrash(fx, alice.id, createdFileIds);
      await fx.app.get(FilesTrashPurgeSweeper).sweepOnce(30);
      expect(await fx.prisma.fileObject.findUnique({ where: { id: oldId } })).toBeNull();
      expect(await fx.prisma.fileObject.findUnique({ where: { id: freshId } })).not.toBeNull();
    }, 60_000);

    it('CAS-дедупликация: 0 оракула конфиденциальных писем в sharedCopiesCount/duplicatesOnly и честная экономия в overview (#1504)', async () => {
      // Два файла на одном физическом CAS-блобе: открытый чат + конфиденциальное письмо.
      const sharedBytes = Buffer.from(`cas-oracle-${fx.runId}-${'x'.repeat(2048)}`);
      const sha = createHash('sha256').update(sharedBytes).digest('hex');
      const openName = `Открытый_чертёж_${fx.runId}.pdf`;
      const openAttId = await uploadChatAttachment(
        fx,
        alice,
        openName,
        sharedBytes,
        createdFileIds,
      );
      const openAtt = await fx.prisma.messageAttachment.findUnique({
        where: { id: openAttId },
        select: { fileId: true },
      });
      const openFileId = openAtt!.fileId;
      const openFile = await fx.prisma.fileObject.findUnique({ where: { id: openFileId } });
      expect(openFile?.blobId).toBeTruthy();

      // Прикрепляем к конфиденциальному письму второй FileObject с тем же blobId.
      const { confFileId } = await seedTestLettersWithFiles(
        fx,
        bob.id,
        createdFileIds,
        createdLetterIds,
      );
      await fx.prisma.fileObject.update({
        where: { id: confFileId },
        data: { key: openFile!.key, blobId: openFile!.blobId, size: openFile!.size },
      });
      await fx.api(adminWithConf, 'POST', '/admin/storage/reindex');

      // Админ БЕЗ права correspondence.view_confidential НЕ должен видеть дубль из секретного письма!
      const queryFiles = async (actor: ChatUser, qs: string) =>
        storageFilesResponseSchema.parse(
          await (await fx.api(actor, 'GET', `/admin/storage/files?${qs}`)).json(),
        );
      const qName = `q=${encodeURIComponent(openName)}`;
      const noConfList = await queryFiles(adminNoConf, qName);
      expect(noConfList.items).toHaveLength(1);
      expect(noConfList.items[0]?.copyCount).toBe(1);
      expect(noConfList.items[0]?.locked).toBe(false);
      expect(JSON.stringify(noConfList)).not.toContain(sha);

      // Список привязок /usages скрывает конфиденциальное письмо от adminNoConf и показывает оба для adminWithConf.
      const noConfUsages = storageFileUsagesResponseSchema.parse(
        await (
          await fx.api(adminNoConf, 'GET', `/admin/storage/files/${openFileId}/usages`)
        ).json(),
      );
      expect(noConfUsages.totalCount).toBe(1);
      const withConfUsages = storageFileUsagesResponseSchema.parse(
        await (
          await fx.api(adminWithConf, 'GET', `/admin/storage/files/${openFileId}/usages`)
        ).json(),
      );
      expect(withConfUsages.totalCount).toBe(2);

      // Админ С правом correspondence.view_confidential видит 1 сгруппированную строку с copyCount === 2 и locked === true.
      const withConfList = await queryFiles(adminWithConf, qName);
      expect(withConfList.items).toHaveLength(1);
      expect(withConfList.items[0]?.copyCount).toBe(2);
      expect(withConfList.items[0]?.locked).toBe(true);

      // Overview честно показывает экономию места для adminWithConf, а для adminNoConf скрывает confidential.
      const ovWithConf = storageOverviewResponseSchema.parse(
        await (await fx.api(adminWithConf, 'GET', '/admin/storage/overview')).json(),
      );
      const ovNoConf = storageOverviewResponseSchema.parse(
        await (await fx.api(adminNoConf, 'GET', '/admin/storage/overview')).json(),
      );
      expect(ovWithConf.silo.savedBytes).toBeGreaterThanOrEqual(sharedBytes.length);
      expect(ovWithConf.silo.savedBytes).toBeGreaterThan(ovNoConf.silo.savedBytes);

      // Анти-оракул trash/purge: adminNoConf удаляет свою копию → получает freedBytes === size (0 оракула),
      // но физический CAS-блоб остаётся 'active' в БД для конфиденциального письма!
      const trashRes = await fx.api(adminNoConf, 'POST', '/admin/storage/files/trash', {
        body: { ids: [openFileId] },
      });
      expect(trashRes.status).toBe(200);
      const purgeRes = await fx.api(adminNoConf, 'POST', '/admin/storage/trash/purge', {
        body: { ids: [openFileId] },
      });
      expect(purgeRes.status).toBe(200);
      expect(storageMutationResultSchema.parse(await purgeRes.json())).toEqual({
        affectedCount: 1,
        freedBytes: sharedBytes.length,
      });
      const blobAfter = await fx.prisma.fileBlob.findUnique({ where: { id: openFile!.blobId! } });
      expect(blobAfter?.state).toBe('active');

      // Живой тест POST /admin/storage/cleanup/prune-versions на PostgreSQL 18 (без ошибки 0A000).
      const verFileId = await seedVersionedFileForPrune(
        fx,
        alice.id,
        openFile!.bucket,
        createdFileIds,
      );
      const pruneRes = await fx.api(adminWithConf, 'POST', '/admin/storage/cleanup/prune-versions');
      expect(pruneRes.status).toBe(200);
      expect(
        storageMutationResultSchema.parse(await pruneRes.json()).affectedCount,
      ).toBeGreaterThanOrEqual(1);
      expect(
        await fx.prisma.fileVersion.count({ where: { fileObjectId: verFileId, version: 1 } }),
      ).toBe(0);
    }, 60_000);
  },
);
