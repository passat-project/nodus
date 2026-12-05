import { randomUUID } from 'node:crypto';

import type { PrismaService } from '../../src/core/database/prisma.service.js';

/** Идентификаторы фикстур интеграционного сценария #1250. */
export interface SearchAttachmentScenarioIds {
  convVisible: string;
  convHidden: string;
  msgPdf: string;
  msgImg: string;
  msgSecret: string;
  fileChatPdf: string;
  fileChatImg: string;
  fileSecretChat: string;
  fileKbPdf: string;
  fileKbSecret: string;
  spacePublic: string;
  spacePrivate: string;
  pagePublic: string;
  pagePrivate: string;
}

/** Генерирует свежий набор UUID для одного запуска сценария #1250. */
export function createScenarioIds(): SearchAttachmentScenarioIds {
  return {
    convVisible: randomUUID(),
    convHidden: randomUUID(),
    msgPdf: randomUUID(),
    msgImg: randomUUID(),
    msgSecret: randomUUID(),
    fileChatPdf: randomUUID(),
    fileChatImg: randomUUID(),
    fileSecretChat: randomUUID(),
    fileKbPdf: randomUUID(),
    fileKbSecret: randomUUID(),
    spacePublic: randomUUID(),
    spacePrivate: randomUUID(),
    pagePublic: randomUUID(),
    pagePrivate: randomUUID(),
  };
}

/** Создаёт файлы, `file_text_extracts`, `file_text_pages`, чаты и БЗ для теста #1250. */
export async function seedSearchAttachmentsFixtures(
  prisma: PrismaService,
  ids: SearchAttachmentScenarioIds,
  aliceId: string,
  bobId: string,
  runTag: string,
): Promise<void> {
  const specs: [string, string, string, 'pdf' | 'image', number, number, string][] = [
    [
      ids.fileChatPdf,
      'spec-chat.pdf',
      'application/pdf',
      'pdf',
      4,
      4,
      `Проектная гидроизоляцонная мембрана кровли ${runTag} утверждена`,
    ],
    [
      ids.fileChatImg,
      'stamp-chat.png',
      'image/png',
      'image',
      1,
      1,
      `Штамп чертежа теплообменник ${runTag} согласован ГИП`,
    ],
    [
      ids.fileSecretChat,
      'secret-chat.pdf',
      'application/pdf',
      'pdf',
      1,
      1,
      `Секретный паропровод ${runTag} закрытого чата`,
    ],
    [
      ids.fileKbPdf,
      'normativ-kb.pdf',
      'application/pdf',
      'pdf',
      2,
      2,
      `Регламент виброизоляции компрессора ${runTag} СН 2.02.05`,
    ],
    [
      ids.fileKbSecret,
      'secret-kb.pdf',
      'application/pdf',
      'pdf',
      1,
      1,
      `Закрытая директива виброизоляции компрессора ${runTag}`,
    ],
  ];

  await prisma.fileObject.createMany({
    data: specs.map(([id, name, mime]) => ({
      id,
      ownerId: aliceId,
      bucket: 'nodus-test',
      key: `test/${runTag}/${id}/${name}`,
      version: 1,
      name,
      mime,
      size: 32_768,
      scanStatus: 'clean',
    })),
  });
  await prisma.fileTextExtract.createMany({
    data: specs.map(([fileId, , , kind, totalPages]) => ({
      fileId,
      version: 1,
      kind,
      pages: [],
      totalPages,
      chars: 90,
      truncated: false,
      scannedPages: [],
      ocrStatus: 'ready',
    })),
  });
  await prisma.fileTextPage.createMany({
    data: specs.map(([fileId, , , , , page, text]) => ({
      fileId,
      version: 1,
      page,
      text,
      source: 'ocr',
      confidence: 0.93,
      ocrStatus: 'ready',
    })),
  });

  await prisma.conversation.createMany({
    data: [
      {
        id: ids.convVisible,
        type: 'group',
        title: `Чат OCR ${runTag}`,
        permissions: {},
        createdBy: aliceId,
      },
      {
        id: ids.convHidden,
        type: 'group',
        title: `Скрытый чат OCR ${runTag}`,
        permissions: {},
        createdBy: bobId,
      },
    ],
  });
  await prisma.conversationMember.createMany({
    data: [
      { conversationId: ids.convVisible, userId: aliceId, role: 'owner' },
      { conversationId: ids.convHidden, userId: bobId, role: 'owner' },
    ],
  });
  await prisma.message.createMany({
    data: [
      {
        id: ids.msgPdf,
        conversationId: ids.convVisible,
        seq: 1,
        authorId: aliceId,
        clientMessageId: `ocr-pdf-${runTag}`,
        text: 'Прикрепляю скан спецификации',
      },
      {
        id: ids.msgImg,
        conversationId: ids.convVisible,
        seq: 2,
        authorId: aliceId,
        clientMessageId: `ocr-img-${runTag}`,
        text: 'Скрин штампа',
      },
      {
        id: ids.msgSecret,
        conversationId: ids.convHidden,
        seq: 1,
        authorId: bobId,
        clientMessageId: `ocr-sec-${runTag}`,
        text: 'Секретный скан',
      },
    ],
  });
  await prisma.messageAttachment.createMany({
    data: [
      {
        messageId: ids.msgPdf,
        fileId: ids.fileChatPdf,
        ownerId: aliceId,
        name: 'spec-chat.pdf',
        size: 32_768,
        mime: 'application/pdf',
        kind: 'file',
      },
      {
        messageId: ids.msgImg,
        fileId: ids.fileChatImg,
        ownerId: aliceId,
        name: 'stamp-chat.png',
        size: 32_768,
        mime: 'image/png',
        kind: 'image',
      },
      {
        messageId: ids.msgSecret,
        fileId: ids.fileSecretChat,
        ownerId: bobId,
        name: 'secret-chat.pdf',
        size: 32_768,
        mime: 'application/pdf',
        kind: 'file',
      },
    ],
  });

  await prisma.kbSpace.createMany({
    data: [
      {
        id: ids.spacePublic,
        kind: 'corporate',
        name: `Открытая БЗ ${runTag}`,
        slug: `open-kb-${runTag}`,
        readMode: 'all',
        editMode: 'restricted',
        createdById: aliceId,
      },
      {
        id: ids.spacePrivate,
        kind: 'corporate',
        name: `Закрытая БЗ ${runTag}`,
        slug: `priv-kb-${runTag}`,
        readMode: 'restricted',
        editMode: 'restricted',
        createdById: bobId,
      },
    ],
  });
  await prisma.kbSpaceAccess.create({
    data: { spaceId: ids.spacePrivate, subjectKind: 'user', subjectId: bobId, level: 'read' },
  });
  const sha = 'a'.repeat(64);
  await prisma.kbPage.createMany({
    data: [
      {
        id: ids.pagePublic,
        spaceId: ids.spacePublic,
        kind: 'page',
        title: `Статья компрессоры ${runTag}`,
        contentMarkdown: 'См. приложенный PDF норматив.',
        contentSha: sha,
        status: 'published',
        authorId: aliceId,
        updatedById: aliceId,
      },
      {
        id: ids.pagePrivate,
        spaceId: ids.spacePrivate,
        kind: 'page',
        title: `Закрытая статья компрессоры ${runTag}`,
        contentMarkdown: 'См. закрытый PDF.',
        contentSha: sha,
        status: 'published',
        authorId: bobId,
        updatedById: bobId,
      },
    ],
  });
  await prisma.kbPageFile.createMany({
    data: [
      { pageId: ids.pagePublic, fileId: ids.fileKbPdf, uploadedById: aliceId },
      { pageId: ids.pagePrivate, fileId: ids.fileKbSecret, uploadedById: bobId },
    ],
  });
}

/** Удаляет все созданные фикстуры сценария #1250 из тестовой БД. */
export async function cleanupSearchAttachmentsFixtures(
  prisma: PrismaService,
  ids: SearchAttachmentScenarioIds,
): Promise<void> {
  const msgIds = [ids.msgPdf, ids.msgImg, ids.msgSecret];
  const pageIds = [ids.pagePublic, ids.pagePrivate];
  const spaceIds = [ids.spacePublic, ids.spacePrivate];
  const fileIds = [
    ids.fileChatPdf,
    ids.fileChatImg,
    ids.fileSecretChat,
    ids.fileKbPdf,
    ids.fileKbSecret,
  ];
  await prisma.searchDocument.deleteMany({
    where: { sourceId: { in: [...msgIds, ...pageIds] } },
  });
  await prisma.kbPageFile.deleteMany({ where: { pageId: { in: pageIds } } });
  await prisma.kbPage.deleteMany({ where: { id: { in: pageIds } } });
  await prisma.kbSpaceAccess.deleteMany({ where: { spaceId: { in: spaceIds } } });
  await prisma.kbSpace.deleteMany({ where: { id: { in: spaceIds } } });
  await prisma.messageAttachment.deleteMany({ where: { messageId: { in: msgIds } } });
  await prisma.message.deleteMany({ where: { id: { in: msgIds } } });
  await prisma.conversation.deleteMany({
    where: { id: { in: [ids.convVisible, ids.convHidden] } },
  });
  await prisma.fileObject.deleteMany({ where: { id: { in: fileIds } } });
}
