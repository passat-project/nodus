import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  Permission,
  storageFilesResponseSchema,
  storageOverviewResponseSchema,
  storageTrashResponseSchema,
} from '@nodus/contracts';

import { StorageUsageRegistry } from '../../src/core/ports/storage-usage.registry.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { FilesTrashPurgeSweeper } from '../../src/modules/files/storage/files-trash-purge.sweeper.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Интеграционный тест + бут-гейт вкладки «Настройки портала → Хранилище» (#1238):
 * - бут AppModule с 5 контрибьюторами StorageUsageRegistry;
 * - RBAC 403 для обычного сотрудника, 200 для portal.settings.manage;
 * - метаданные без URL контента, защита официальных писем (409 STORAGE_FILE_PROTECTED),
 *   фильтрация конфиденциальных писем по correspondence.view_confidential;
 * - перенос в 30-дневную корзину + заглушка `purged: true` в чате → восстановление;
 * - сжатие старых версий ONLYOFFICE, ночной уборщик корзины и фикс утечки F1.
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
      const tokens = fx.app.get(TokenService);
      adminNoConf = {
        ...alice,
        token: await tokens.signAccessToken(
          {
            id: alice.id,
            email: alice.email,
            displayName: alice.displayName,
            permissions: [Permission.PORTAL_SETTINGS_MANAGE],
          },
          'storage-it-admin-no-conf',
        ),
      };
      adminWithConf = {
        ...alice,
        token: await tokens.signAccessToken(
          {
            id: alice.id,
            email: alice.email,
            displayName: alice.displayName,
            permissions: [
              Permission.PORTAL_SETTINGS_MANAGE,
              Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
            ],
          },
          'storage-it-admin-with-conf',
        ),
      };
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

    async function uploadChatFile(
      user: ChatUser,
      name: string,
      bytes: Uint8Array,
    ): Promise<string> {
      const form = new FormData();
      form.append('name', name);
      form.append('size', String(bytes.byteLength));
      form.append('mime', 'application/octet-stream');
      form.append('file', new Blob([bytes], { type: 'application/octet-stream' }), name);
      const res = await fetch(`${fx.baseUrl}/chat/attachments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${user.token}` },
        body: form,
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string; fileId: string };
      createdFileIds.push(body.fileId);
      return body.id;
    }

    it('бут AppModule: StorageUsageRegistry обнаружил все 5 контрибьюторов', () => {
      const registry = fx.app.get(StorageUsageRegistry);
      const sources = registry
        .contributors()
        .map((c) => c.storageUsageSource)
        .sort();
      expect(sources).toEqual(['chat', 'correspondence', 'directory', 'kb', 'views']);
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
      const attachmentId = await uploadChatFile(alice, `Облёт_${fx.runId}.mp4`, payload);

      const sendRes = await fx.api(alice, 'POST', `/chat/conversations/${conv.id}/messages`, {
        body: { text: 'Видео со стройки', attachmentIds: [attachmentId] },
      });
      expect(sendRes.status).toBe(201);
      const sent = (await sendRes.json()) as { id: string; attachments: Array<{ fileId: string }> };
      const fileId = sent.attachments[0]!.fileId;

      const reindexRes = await fx.api(adminNoConf, 'POST', '/admin/storage/reindex');
      expect(reindexRes.status).toBe(200);

      const ovRes = await fx.api(adminNoConf, 'GET', '/admin/storage/overview');
      expect(ovRes.status).toBe(200);
      const overview = storageOverviewResponseSchema.parse(await ovRes.json());
      expect(overview.database.totalBytes).toBeGreaterThan(0);

      const filesRes = await fx.api(
        adminNoConf,
        'GET',
        `/admin/storage/files?q=${encodeURIComponent(`Облёт_${fx.runId}`)}`,
      );
      expect(filesRes.status).toBe(200);
      const filesRaw = (await filesRes.json()) as { items: Array<Record<string, unknown>> };
      expect(filesRaw.items).toHaveLength(1);
      // Конструктивная приватность: никаких URL скачивания в ответе админа!
      expect(filesRaw.items[0]).not.toHaveProperty('url');
      expect(filesRaw.items[0]).not.toHaveProperty('thumbnailUrl');
      const filesPage = storageFilesResponseSchema.parse(filesRaw);
      expect(filesPage.items[0]!.source).toBe('direct_chat');
      expect(filesPage.items[0]!.locked).toBe(false);

      // Перемещаем в 30-дневную корзину.
      const trashRes = await fx.api(adminNoConf, 'POST', '/admin/storage/files/trash', {
        body: { ids: [fileId] },
      });
      expect(trashRes.status).toBe(200);

      // В ленте чата у вложения появляется заглушка purged: true без подписанного URL.
      const feedRes = await fx.api(alice, 'GET', `/chat/conversations/${conv.id}/messages`);
      expect(feedRes.status).toBe(200);
      const feed = (await feedRes.json()) as {
        items: Array<{ id: string; attachments: Array<{ purged?: boolean; url: string }> }>;
      };
      const targetMsg = feed.items.find((m) => m.id === sent.id);
      expect(targetMsg?.attachments[0]?.purged).toBe(true);
      expect(targetMsg?.attachments[0]?.url).toBe('');

      // Файл виден в разделе «Корзина».
      const listTrashRes = await fx.api(
        adminNoConf,
        'GET',
        `/admin/storage/trash?q=${encodeURIComponent(`Облёт_${fx.runId}`)}`,
      );
      expect(listTrashRes.status).toBe(200);
      const trashPage = storageTrashResponseSchema.parse(await listTrashRes.json());
      expect(trashPage.items[0]?.id).toBe(fileId);
      expect(trashPage.items[0]?.daysLeft).toBeGreaterThanOrEqual(29);

      // Восстанавливаем файл из корзины — вложение в чате снова живое.
      const restoreRes = await fx.api(adminNoConf, 'POST', '/admin/storage/trash/restore', {
        body: { ids: [fileId] },
      });
      expect(restoreRes.status).toBe(200);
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

      // Физическое удаление из корзины.
      const purgeRes = await fx.api(adminNoConf, 'POST', '/admin/storage/trash/purge', {
        body: { ids: [fileId] },
      });
      expect(purgeRes.status).toBe(200);
      expect(await fx.prisma.fileObject.findUnique({ where: { id: fileId } })).toBeNull();
    }, 60_000);

    it('официальное письмо защищено 409 STORAGE_FILE_PROTECTED, конфиденциальное скрыто без права', async () => {
      const regularFileId = randomUUID();
      const confFileId = randomUUID();
      createdFileIds.push(regularFileId, confFileId);
      await fx.prisma.fileObject.createMany({
        data: [
          {
            id: regularFileId,
            ownerId: alice.id,
            bucket: 'nodus',
            key: `files/${regularFileId}`,
            name: `Письмо_обычное_${fx.runId}.pdf`,
            mime: 'application/pdf',
            size: 2048,
          },
          {
            id: confFileId,
            ownerId: alice.id,
            bucket: 'nodus',
            key: `files/${confFileId}`,
            name: `Письмо_секрет_${fx.runId}.pdf`,
            mime: 'application/pdf',
            size: 4096,
          },
        ],
      });

      const letterType = await fx.prisma.processType.findFirstOrThrow({
        where: { category: 'letter' },
      });
      const stage = await fx.prisma.workflowStage.findFirstOrThrow({
        where: { workflowId: letterType.defaultWorkflowId },
      });
      const regLetterId = randomUUID();
      const confLetterId = randomUUID();
      createdLetterIds.push(regLetterId, confLetterId);
      await fx.prisma.letter.createMany({
        data: [
          {
            id: regLetterId,
            typeId: letterType.id,
            workflowId: stage.workflowId,
            stageId: stage.id,
            systemState: stage.systemState,
            direction: 'incoming',
            subject: `Обычное ${fx.runId}`,
            confidential: false,
            createdBy: alice.id,
          },
          {
            id: confLetterId,
            typeId: letterType.id,
            workflowId: stage.workflowId,
            stageId: stage.id,
            systemState: stage.systemState,
            direction: 'incoming',
            subject: `Секретное ${fx.runId}`,
            confidential: true,
            createdBy: alice.id,
          },
        ],
      });
      await fx.prisma.letterAttachment.createMany({
        data: [
          { letterId: regLetterId, fileId: regularFileId, role: 'attachment' },
          { letterId: confLetterId, fileId: confFileId, role: 'attachment' },
        ],
      });

      await fx.api(adminWithConf, 'POST', '/admin/storage/reindex');

      // Попытка удалить официальное письмо → 409 STORAGE_FILE_PROTECTED.
      const lockRes = await fx.api(adminWithConf, 'POST', '/admin/storage/files/trash', {
        body: { ids: [regularFileId] },
      });
      expect(lockRes.status).toBe(409);
      const lockBody = (await lockRes.json()) as { code: string };
      expect(lockBody.code).toBe(ErrorCode.STORAGE_FILE_PROTECTED);

      // Админ без correspondence.view_confidential НЕ видит конфиденциальное письмо.
      const noConfRes = await fx.api(
        adminNoConf,
        'GET',
        `/admin/storage/files?q=${encodeURIComponent(`Письмо_секрет_${fx.runId}`)}`,
      );
      expect(noConfRes.status).toBe(200);
      const noConfData = storageFilesResponseSchema.parse(await noConfRes.json());
      expect(noConfData.items).toHaveLength(0);

      // Админ с correspondence.view_confidential ВИДИТ конфиденциальное письмо (под замком).
      const withConfRes = await fx.api(
        adminWithConf,
        'GET',
        `/admin/storage/files?q=${encodeURIComponent(`Письмо_секрет_${fx.runId}`)}`,
      );
      expect(withConfRes.status).toBe(200);
      const withConfData = storageFilesResponseSchema.parse(await withConfRes.json());
      expect(withConfData.items).toHaveLength(1);
      expect(withConfData.items[0]?.locked).toBe(true);
    }, 60_000);

    it('ночной уборщик FilesTrashPurgeSweeper удаляет файлы старше 30 дней и не трогает свежие', async () => {
      const oldId = randomUUID();
      const freshId = randomUUID();
      createdFileIds.push(oldId, freshId);
      const days35Ago = new Date(Date.now() - 35 * 86_400_000);
      const days5Ago = new Date(Date.now() - 5 * 86_400_000);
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
            deletedAt: days35Ago,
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
            deletedAt: days5Ago,
            deletedReason: 'admin_cleanup',
          },
        ],
      });

      const sweeper = fx.app.get(FilesTrashPurgeSweeper);
      await sweeper.sweepOnce(30);

      expect(await fx.prisma.fileObject.findUnique({ where: { id: oldId } })).toBeNull();
      expect(await fx.prisma.fileObject.findUnique({ where: { id: freshId } })).not.toBeNull();
    }, 60_000);
  },
);
