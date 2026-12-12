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
