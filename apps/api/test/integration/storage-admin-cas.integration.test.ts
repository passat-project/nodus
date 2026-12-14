import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storageMutationResultSchema, storageOverviewResponseSchema } from '@nodus/contracts';

import { FILE_STORAGE } from '../../src/core/ports/file-storage.port.js';
import type { FileStorageProvider } from '../../src/modules/files/file-storage.provider.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import {
  issueStorageAdmins,
  seedTestLettersWithFiles,
  uploadChatAttachment,
} from './storage-admin.fixtures.js';

/**
 * Живые интеграционные тесты fail-closed анти-оракула `adminNoConf` (#1504):
 * - дочерний `derived_from` (миниатюра / `body_pdf`) конфиденциального письма не искажает
 *   `overview` и не занижает `freedBytes` при `trash/purge`;
 * - свежие неиндексированные конфиденциальные файлы и их старые версии защищены must-be-fresh
 *   проверкой в `POST /admin/storage/cleanup/prune-versions`.
 */
describe.skipIf(!process.env.DATABASE_URL || !process.env.STORAGE_ACCESS_KEY)(
  'storage-admin: fail-closed анти-оракул derived_from и must-be-fresh prune-versions (#1504)',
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
      alice = fx.users.alice;
      bob = fx.users.bob;
      ({ adminNoConf, adminWithConf } = await issueStorageAdmins(fx, alice));
    }, 120_000);

    afterAll(async () => {
      if (fx) {
        if (createdLetterIds.length > 0) {
          await fx.prisma.letterAttachment.deleteMany({
            where: { letterId: { in: createdLetterIds } },
          });
          await fx.prisma.letter.deleteMany({ where: { id: { in: createdLetterIds } } });
        }
        if (createdFileIds.length > 0) {
          await fx.app
            .get<FileStorageProvider>(FILE_STORAGE)
            .remove(createdFileIds)
            .catch(() => undefined);
        }
        await fx.cleanup();
      }
    }, 60_000);

    it('дочерний derived_from конфиденциального письма и свежая версия не утекают и не удаляются adminNoConf', async () => {
      // 1. Загружаем открытый файл в чат (получаем реальный CAS-блоб в SILO) и индексируем его.
      const sharedBytes = Buffer.from(`derived-oracle-${fx.runId}-${'z'.repeat(1500)}`);
      const attId = await uploadChatAttachment(
        fx,
        alice,
        `open-img-${fx.runId}.png`,
        sharedBytes,
        createdFileIds,
      );
      const openFileId = (
        await fx.prisma.messageAttachment.findUniqueOrThrow({
          where: { id: attId },
          select: { fileId: true },
        })
      ).fileId;
      const openFile = await fx.prisma.fileObject.findUniqueOrThrow({ where: { id: openFileId } });
      await fx.api(adminWithConf, 'POST', '/admin/storage/reindex');

      const ovBefore = storageOverviewResponseSchema.parse(
        await (await fx.api(adminNoConf, 'GET', '/admin/storage/overview')).json(),
      );

      // 2. Создаём конфиденциальное письмо (БЕЗ повторного reindex!) + дочерний `derived_from`
      //    с тем же CAS-блобом + промежуточную версию v1 < v2 у конфиденциального файла.
      const { confFileId } = await seedTestLettersWithFiles(
        fx,
        bob.id,
        createdFileIds,
        createdLetterIds,
      );
      const childThumbId = randomUUID();
      createdFileIds.push(childThumbId);
      await fx.prisma.fileObject.create({
        data: {
          id: childThumbId,
          ownerId: bob.id,
          bucket: openFile.bucket,
          key: openFile.key,
          blobId: openFile.blobId,
          name: `thumb-${fx.runId}.webp`,
          mime: 'image/webp',
          size: openFile.size,
          derivedFrom: confFileId,
        },
      });
      await fx.prisma.fileObject.update({
        where: { id: confFileId },
        data: { version: 2 },
      });
      await fx.prisma.fileVersion.createMany({
        data: [
          {
            fileObjectId: confFileId,
            version: 1,
            key: `files/${confFileId}-v1`,
            size: 512,
            mime: 'application/pdf',
          },
          {
            fileObjectId: confFileId,
            version: 2,
            key: `files/${confFileId}`,
            size: 4096,
            mime: 'application/pdf',
          },
        ],
      });

      // 3. Fail-closed `/overview` для adminNoConf НЕ изменился от появления неиндексированного
      //    конфиденциального письма и его дочернего `derived_from`.
      const ovAfter = storageOverviewResponseSchema.parse(
        await (await fx.api(adminNoConf, 'GET', '/admin/storage/overview')).json(),
      );
      expect(ovAfter.silo.totalBytes).toBe(ovBefore.silo.totalBytes);
      expect(ovAfter.silo.uniqueBlobsCount).toBe(ovBefore.silo.uniqueBlobsCount);
      expect(ovAfter.silo.savedBytes).toBe(ovBefore.silo.savedBytes);

      // 4. `prune-versions` от adminNoConf НЕ удаляет v1 конфиденциального письма (fail-closed + must-be-fresh).
      const pruneNoConf = await fx.api(
        adminNoConf,
        'POST',
        '/admin/storage/cleanup/prune-versions',
      );
      expect(pruneNoConf.status).toBe(200);
      expect(
        await fx.prisma.fileVersion.count({ where: { fileObjectId: confFileId, version: 1 } }),
      ).toBe(1);

      // 5. После `trash/purge` открытой копии adminNoConf получает `freedBytes === size` (0 оракула),
      //    хотя дочерний `derived_from` конфиденциального письма продолжает держать CAS-блоб active!
      await fx.api(adminNoConf, 'POST', '/admin/storage/files/trash', {
        body: { ids: [openFileId] },
      });
      const purgeRes = await fx.api(adminNoConf, 'POST', '/admin/storage/trash/purge', {
        body: { ids: [openFileId] },
      });
      expect(purgeRes.status).toBe(200);
      expect(storageMutationResultSchema.parse(await purgeRes.json())).toEqual({
        affectedCount: 1,
        freedBytes: sharedBytes.length,
      });
      const blobAfter = await fx.prisma.fileBlob.findUnique({ where: { id: openFile.blobId! } });
      expect(blobAfter?.state).toBe('active');
    }, 60_000);
  },
);
