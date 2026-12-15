import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { Permission } from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import type { ChatTestFixture, ChatUser } from './chat-fixtures.js';

/** Выпускает пару админ-токенов: без права `correspondence.view_confidential` и с ним. */
export async function issueStorageAdmins(
  fx: ChatTestFixture<'alice' | 'bob'>,
  baseUser: ChatUser,
): Promise<{ adminNoConf: ChatUser; adminWithConf: ChatUser }> {
  const tokens = fx.app.get(TokenService);
  const adminNoConf: ChatUser = {
    ...baseUser,
    token: await tokens.signAccessToken(
      {
        id: baseUser.id,
        email: baseUser.email,
        displayName: baseUser.displayName,
        permissions: [Permission.PORTAL_SETTINGS_MANAGE],
      },
      'storage-it-admin-no-conf',
    ),
  };
  const adminWithConf: ChatUser = {
    ...baseUser,
    token: await tokens.signAccessToken(
      {
        id: baseUser.id,
        email: baseUser.email,
        displayName: baseUser.displayName,
        permissions: [
          Permission.PORTAL_SETTINGS_MANAGE,
          Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
        ],
      },
      'storage-it-admin-with-conf',
    ),
  };
  return { adminNoConf, adminWithConf };
}

/** Загружает файл вложения чата через multipart-эндпоинт и регистрирует его в списке очистки. */
export async function uploadChatAttachment(
  fx: ChatTestFixture<'alice' | 'bob'>,
  user: ChatUser,
  name: string,
  bytes: Uint8Array,
  createdFileIds: string[],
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

/** Создаёт в тестовой БД пару писем (обычное и конфиденциальное) с файлами-вложениями. */
export async function seedTestLettersWithFiles(
  fx: ChatTestFixture<'alice' | 'bob'>,
  ownerId: string,
  createdFileIds: string[],
  createdLetterIds: string[],
): Promise<{ regularFileId: string; confFileId: string }> {
  const regularFileId = randomUUID();
  const confFileId = randomUUID();
  createdFileIds.push(regularFileId, confFileId);
  await fx.prisma.fileObject.createMany({
    data: [
      {
        id: regularFileId,
        ownerId,
        bucket: 'nodus',
        key: `files/${regularFileId}`,
        name: `Письмо_обычное_${fx.runId}.pdf`,
        mime: 'application/pdf',
        size: 2048,
      },
      {
        id: confFileId,
        ownerId,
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
  const schemeEntry = await fx.prisma.workflowSchemeEntry.findFirstOrThrow({
    where: { processTypeId: letterType.id },
  });
  const stage = await fx.prisma.workflowStage.findFirstOrThrow({
    where: { workflowId: schemeEntry.workflowId },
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
        createdBy: ownerId,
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
        createdBy: ownerId,
      },
    ],
  });
  await fx.prisma.letterAttachment.createMany({
    data: [
      { letterId: regLetterId, fileId: regularFileId, role: 'attachment' },
      { letterId: confLetterId, fileId: confFileId, role: 'attachment' },
    ],
  });
  return { regularFileId, confFileId };
}

/** Создаёт 2-версионный файл для живой проверки `POST /admin/storage/cleanup/prune-versions` (#1504). */
export async function seedVersionedFileForPrune(
  fx: ChatTestFixture<'alice' | 'bob'>,
  ownerId: string,
  bucket: string,
  createdFileIds: string[],
): Promise<string> {
  const fileId = randomUUID();
  createdFileIds.push(fileId);
  await fx.prisma.fileObject.create({
    data: {
      id: fileId,
      ownerId,
      bucket,
      key: `files/${fileId}-v2`,
      version: 2,
      name: `ver-prune-${fx.runId}.docx`,
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 512,
      versions: {
        create: [
          { version: 1, key: `files/${fileId}-v1`, size: 256, mime: 'application/octet-stream' },
          { version: 2, key: `files/${fileId}-v2`, size: 512, mime: 'application/octet-stream' },
        ],
      },
    },
  });
  return fileId;
}

/** Создаёт пару записей корзины (просроченная 35 дн. и свежая 5 дн.) для теста sweeper. */
export async function seedExpiredAndFreshTrash(
  fx: ChatTestFixture<'alice' | 'bob'>,
  ownerId: string,
  createdFileIds: string[],
): Promise<{ oldId: string; freshId: string }> {
  const oldId = randomUUID();
  const freshId = randomUUID();
  createdFileIds.push(oldId, freshId);
  await fx.prisma.fileObject.createMany({
    data: [
      {
        id: oldId,
        ownerId,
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
        ownerId,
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
  return { oldId, freshId };
}

/** Очищает тестовые письма, вложения и файлы интеграционного теста хранилища. */
export async function cleanupStorageAdminTestData(
  fx: ChatTestFixture<'alice' | 'bob'>,
  storage: { remove(ids: string[]): Promise<unknown> },
  ownerIds: string[],
  createdLetterIds: string[],
  createdFileIds: string[],
): Promise<void> {
  if (createdLetterIds.length > 0) {
    await fx.prisma.letterAttachment.deleteMany({ where: { letterId: { in: createdLetterIds } } });
    await fx.prisma.letter.deleteMany({ where: { id: { in: createdLetterIds } } });
  }
  const ownerFiles = await fx.prisma.fileObject.findMany({
    where: { ownerId: { in: ownerIds } },
    select: { id: true },
  });
  const allIds = [...new Set([...createdFileIds, ...ownerFiles.map((f) => f.id)])];
  await fx.prisma.messageAttachment.deleteMany({ where: { ownerId: { in: ownerIds } } });
  if (allIds.length > 0) {
    await storage.remove(allIds).catch(() => undefined);
  }
}
