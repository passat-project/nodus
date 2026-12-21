import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { FILE_STORAGE } from '../../src/core/ports/file-storage.port.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import type { FileStorageProvider } from '../../src/modules/files/file-storage.provider.js';
import { StorageCleanupService } from '../../src/modules/files/admin/storage-cleanup.service.js';
import { StorageIndexService } from '../../src/modules/files/admin/storage-index.service.js';
import { FilesTrashPurgeSweeper } from '../../src/modules/files/storage/files-trash-purge.sweeper.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Интеграционный тест критических инвариантов PR 4A (#1709) на реальной PostgreSQL:
 * - W7-02: защита живых файлов, разделяемых `fileId`, дериватов (`derivedFrom`) и
 *   конкурентных привязок от физического удаления при уборке и в ночном sweeper;
 * - W7-03 / W7-04: строгое разделение доменов приватности (`letter_confidential`,
 *   `secret_project`, `private_task`, `personal_report`, `restricted_kb`) и fail-closed
 *   поведение для строк без `privacy_domains`.
 */
describe.skipIf(!process.env.DATABASE_URL || !process.env.STORAGE_ACCESS_KEY)(
  'storage-cleanup-privacy: защита живых файлов и домены приватности (integration, #1709)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let adminLetterConf: ChatUser;
    let adminSecretProj: ChatUser;
    let adminBoth: ChatUser;

    const createdFileIds: string[] = [];
    const createdExportIds: string[] = [];
    const createdAttachmentIds: string[] = [];
    const createdMessageIds: string[] = [];
    let conversationId: string;

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob']);
      ({ alice, bob } = fx.users);
      const tokens = fx.app.get(TokenService);

      const signWith = async (permissions: Permission[], sid: string): Promise<ChatUser> => ({
        ...alice,
        token: await tokens.signAccessToken(
          {
            id: alice.id,
            email: alice.email,
            displayName: alice.displayName,
            permissions,
          },
          sid,
        ),
      });

      adminLetterConf = await signWith(
        [Permission.PORTAL_SETTINGS_MANAGE, Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL],
        'w4a-it-letter-conf',
      );
      adminSecretProj = await signWith(
        [Permission.PORTAL_SETTINGS_MANAGE, Permission.PROJECT_VIEW_SECRET],
        'w4a-it-secret-proj',
      );
      adminBoth = await signWith(
        [
          Permission.PORTAL_SETTINGS_MANAGE,
          Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
          Permission.PROJECT_VIEW_SECRET,
        ],
        'w4a-it-both',
      );

      const conv = await fx.prisma.conversation.create({
        data: {
          type: 'group',
          title: `w4a-cleanup-${fx.runId}`,
          permissions: {},
          createdBy: alice.id,
        },
      });
      conversationId = conv.id;
      await fx.prisma.conversationMember.createMany({
        data: [
          { conversationId, userId: alice.id, role: 'owner' },
          { conversationId, userId: bob.id, role: 'member' },
        ],
      });
    }, 120_000);

    afterAll(async () => {
      if (!fx) return;
      try {
        await fx.quiesce();
        await fx.prisma.user.updateMany({
          where: { id: { in: [alice.id, bob.id] } },
          data: { avatarFileId: null },
        });
        if (createdExportIds.length > 0) {
          await fx.prisma.listExport.deleteMany({ where: { id: { in: createdExportIds } } });
        }
        if (createdAttachmentIds.length > 0) {
          await fx.prisma.messageAttachment.deleteMany({
            where: { id: { in: createdAttachmentIds } },
          });
        }
        if (createdMessageIds.length > 0) {
          await fx.prisma.message.deleteMany({ where: { id: { in: createdMessageIds } } });
        }
        if (conversationId) {
          await fx.prisma.conversationMember.deleteMany({ where: { conversationId } });
          await fx.prisma.conversation.deleteMany({ where: { id: conversationId } });
        }
        if (createdFileIds.length > 0) {
          await fx.prisma.fileUsageIndex.deleteMany({
            where: { fileId: { in: createdFileIds } },
          });
          const storage = fx.app.get<FileStorageProvider>(FILE_STORAGE);
          await storage.remove(createdFileIds).catch(() => undefined);
        }
      } finally {
        await fx.cleanup();
      }
    });

    it('W7-02: cleanupUnclaimedAndExports и sweeper НЕ удаляют разделяемый живой файл и родителя живого деривата, но удаляют реального сироту', async () => {
      const cleanupService = fx.app.get(StorageCleanupService);
      const sweeper = fx.app.get(FilesTrashPurgeSweeper);
      const expiredAt = new Date(Date.now() - 10 * 86_400_000);

      // 1. Разделяемый fileId: одновременно просроченный экспорт И живое вложение сообщения чата.
      const sharedLiveFileId = randomUUID();
      // 2. Родительский файл + дериват (derivedFrom), который является живым аватаром пользователя.
      const rootAvatarId = randomUUID();
      const derivedAvatarId = randomUUID();
      // 3. Действительно осиротевший файл (только просроченный экспорт, других ссылок нет).
      const pureOrphanExportFileId = randomUUID();
      createdFileIds.push(sharedLiveFileId, rootAvatarId, derivedAvatarId, pureOrphanExportFileId);

      const makeFile = (
        id: string,
        name: string,
        mime: string,
        size: number,
        derivedFrom?: string,
      ) => ({
        id,
        ownerId: alice.id,
        bucket: 'nodus',
        key: `files/${id}`,
        name,
        mime,
        size,
        ...(derivedFrom ? { derivedFrom } : {}),
      });
      await fx.prisma.fileObject.createMany({
        data: [
          makeFile(sharedLiveFileId, `shared-live-${fx.runId}.csv`, 'text/csv', 1024),
          makeFile(rootAvatarId, `avatar-orig-${fx.runId}.png`, 'image/png', 2048),
          makeFile(
            derivedAvatarId,
            `avatar-webp-${fx.runId}.webp`,
            'image/webp',
            512,
            rootAvatarId,
          ),
          makeFile(pureOrphanExportFileId, `orphan-export-${fx.runId}.csv`, 'text/csv', 768),
        ],
      });

      const msg = await fx.prisma.message.create({
        data: {
          conversationId,
          authorId: alice.id,
          clientMessageId: `w4a-${fx.runId}-1`,
          text: `live attachment ${fx.runId}`,
          seq: 1,
        },
      });
      createdMessageIds.push(msg.id);

      const liveAtt = await fx.prisma.messageAttachment.create({
        data: {
          messageId: msg.id,
          conversationId,
          messageSeq: 1n,
          fileId: sharedLiveFileId,
          ownerId: alice.id,
          name: `shared-live-${fx.runId}.csv`,
          mime: 'text/csv',
          size: 1024,
          kind: 'file',
        },
      });
      createdAttachmentIds.push(liveAtt.id);

      // Привязываем дериват как живой аватар пользователя bob.
      await fx.prisma.user.update({
        where: { id: bob.id },
        data: { avatarFileId: derivedAvatarId },
      });

      // Просроченные экспорты ссылаются на все 3 корневых файла (симуляция возврата кандидатов уборки).
      const makeExp = (id: string, fileId: string) => ({
        id,
        requestedBy: alice.id,
        entity: 'task',
        scopeJson: {},
        status: 'done',
        fileId,
        createdAt: expiredAt,
      });
      const [exp1, exp2, exp3] = [randomUUID(), randomUUID(), randomUUID()];
      createdExportIds.push(exp1, exp2, exp3);
      await fx.prisma.listExport.createMany({
        data: [
          makeExp(exp1, sharedLiveFileId),
          makeExp(exp2, rootAvatarId),
          makeExp(exp3, pureOrphanExportFileId),
        ],
      });

      const actor: AuthUser = {
        id: alice.id,
        email: alice.email,
        displayName: alice.displayName,
        permissions: [Permission.PORTAL_SETTINGS_MANAGE],
      };

      await cleanupService.cleanupUnclaimedAndExports(actor);

      // Проверяем БД: живой разделяемый файл и корень с живым дериватом ЦЕЛЫ, а сирота удалён.
      const remaining = await fx.prisma.fileObject.findMany({
        where: {
          id: { in: [sharedLiveFileId, rootAvatarId, derivedAvatarId, pureOrphanExportFileId] },
        },
        select: { id: true },
      });
      const remainingIds = new Set(remaining.map((r) => r.id));
      expect(remainingIds.has(sharedLiveFileId)).toBe(true);
      expect(remainingIds.has(rootAvatarId)).toBe(true);
      expect(remainingIds.has(derivedAvatarId)).toBe(true);
      expect(remainingIds.has(pureOrphanExportFileId)).toBe(false);

      // Повторно создаём просроченный экспорт на живой файл и прогоняем ночной sweeper.
      const exp4 = randomUUID();
      createdExportIds.push(exp4);
      await fx.prisma.listExport.create({ data: makeExp(exp4, sharedLiveFileId) });

      await sweeper.sweepOnce();
      const stillAlive = await fx.prisma.fileObject.findUnique({
        where: { id: sharedLiveFileId },
        select: { id: true },
      });
      expect(stillAlive).not.toBeNull();
    });

    it('W7-03/W7-04: разделение доменов приватности в file_usage_index (letter_confidential vs secret_project vs закрытые домены)', async () => {
      const fLetter = randomUUID();
      const fSecretProj = randomUUID();
      const fPrivateTask = randomUUID();
      const fPersonalReport = randomUUID();
      const fRestrictedKb = randomUUID();
      const fLegacyEmpty = randomUUID();
      const fOpen = randomUUID();
      const allIds = [
        fLetter,
        fSecretProj,
        fPrivateTask,
        fPersonalReport,
        fRestrictedKb,
        fLegacyEmpty,
        fOpen,
      ];
      createdFileIds.push(...allIds);

      const tag = `dom-${fx.runId}`;
      await fx.prisma.fileObject.createMany({
        data: allIds.map((id, idx) => ({
          id,
          ownerId: alice.id,
          bucket: 'nodus',
          key: `files/${id}`,
          name: `${tag}-${idx}.pdf`,
          mime: 'application/pdf',
          size: 1000 + idx,
        })),
      });

      // Инициализируем индекс, затем заменяем строки наших 7 файлов контролируемыми доменами приватности.
      await fx.app.get(StorageIndexService).ensureIndexPopulated();
      await fx.prisma.fileUsageIndex.deleteMany({ where: { fileId: { in: allIds } } });
      const now = new Date();
      const usageRow = (
        fileId: string,
        source: string,
        confidential: boolean,
        privacyDomains: string[],
        totalBytes: bigint,
      ) => ({
        fileId,
        ownerId: alice.id,
        source,
        category: 'document',
        locked: false,
        confidential,
        privacyDomains,
        versionsBytes: 0n,
        derivativesBytes: 0n,
        totalBytes,
        versionCount: 1,
        indexedAt: now,
      });
      await fx.prisma.fileUsageIndex.createMany({
        data: [
          usageRow(fLetter, 'letter', true, ['letter_confidential'], 1000n),
          usageRow(fSecretProj, 'project', true, ['secret_project'], 1001n),
          usageRow(fPrivateTask, 'task', true, ['private_task'], 1002n),
          usageRow(fPersonalReport, 'report', true, ['personal_report'], 1003n),
          usageRow(fRestrictedKb, 'kb', true, ['restricted_kb'], 1004n),
          usageRow(fLegacyEmpty, 'letter', true, [], 1005n),
          usageRow(fOpen, 'group_chat', false, [], 1006n),
        ],
        skipDuplicates: true,
      });

      const listFor = async (user: ChatUser): Promise<string[]> => {
        const res = await fx.api(user, 'GET', `/admin/storage/files?q=${encodeURIComponent(tag)}`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as { items: Array<{ id: string }> };
        return body.items.map((i) => i.id).sort();
      };

      // Админ с CORRESPONDENCE_VIEW_CONFIDENTIAL видит open + letter_confidential, но НЕ secret_project.
      expect(await listFor(adminLetterConf)).toEqual([fOpen, fLetter].sort());
      // Админ с PROJECT_VIEW_SECRET видит open + secret_project, но НЕ letter_confidential.
      expect(await listFor(adminSecretProj)).toEqual([fOpen, fSecretProj].sort());
      // Даже админ с обоими правами НЕ видит private_task, personal_report, restricted_kb и legacy без доменов.
      expect(await listFor(adminBoth)).toEqual([fOpen, fLetter, fSecretProj].sort());
    });
  },
);
