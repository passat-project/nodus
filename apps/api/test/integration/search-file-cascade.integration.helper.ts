import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';

import type { PrismaService } from '../../src/core/database/prisma.service.js';
import type { SearchIndexService } from '../../src/modules/search/search-index.service.js';

/**
 * Интеграционный регрессионный сценарий ADR-0050 (#1833):
 * открытый PDF с `file_text_extracts.updated_at > file_objects.created_at` при очистке
 * `file_text_extracts` и переводе проекта `open → secret` обязан обнулить `body` /
 * `attachment_file_ids` и выставить `confidential = true, ai_excluded = true` в `search_documents`
 * (монотонность `source_updated_at` не даёт откатить обновление).
 */
export async function assertFileCascadePurgesSearchDoc(params: {
  prisma: PrismaService;
  index: SearchIndexService;
  aliceId: string;
  openProjId: string;
  openProjChatId: string;
  tag: string;
  invalidateProjectScope: () => void;
}): Promise<void> {
  const { prisma, index, aliceId, openProjId, openProjChatId, tag, invalidateProjectScope } =
    params;
  const projPdfId = randomUUID();
  const projPdfMsgId = randomUUID();
  await prisma.fileObject.create({
    data: {
      id: projPdfId,
      bucket: 'nodus',
      key: `files/test/${projPdfId}.pdf`,
      ownerId: aliceId,
      name: `КаскадСекрет_${tag}.pdf`,
      mime: 'application/pdf',
      size: 12_345,
      scanStatus: 'clean',
      createdAt: new Date('2026-01-10T10:00:00.000Z'),
    },
  });
  await prisma.fileTextExtract.create({
    data: {
      fileId: projPdfId,
      version: 1,
      kind: 'pdf',
      pages: [],
      chars: 60,
      ocrStatus: 'ready',
      updatedAt: new Date('2026-06-15T12:00:00.000Z'),
    },
  });
  await prisma.fileTextPage.create({
    data: {
      fileId: projPdfId,
      page: 1,
      version: 1,
      text: `СекретнаяСметаКаскад${tag}`,
      source: 'native',
      ocrStatus: 'ready',
    },
  });
  await prisma.message.create({
    data: {
      id: projPdfMsgId,
      conversationId: openProjChatId,
      clientMessageId: randomUUID(),
      seq: 2n,
      authorId: aliceId,
      text: 'Смета в чате открытого проекта',
      createdAt: new Date(),
    },
  });
  await prisma.messageAttachment.create({
    data: {
      messageId: projPdfMsgId,
      fileId: projPdfId,
      ownerId: aliceId,
      kind: 'file',
      name: `КаскадСекрет_${tag}.pdf`,
      mime: 'application/pdf',
      size: 12_345,
    },
  });
  await index.indexIds('message', [projPdfMsgId]);
  const beforeCascade = await prisma.$queryRaw<
    Array<{ confidential: boolean; ai_excluded: boolean; body: string }>
  >`SELECT confidential, ai_excluded, body FROM search_documents WHERE source_type = 'file' AND source_id = ${projPdfId}::uuid`;
  expect(beforeCascade[0]).toMatchObject({ confidential: false, ai_excluded: false });
  expect(beforeCascade[0]?.body).toContain(`СекретнаяСметаКаскад${tag}`);

  await prisma.fileTextExtract.deleteMany({ where: { fileId: projPdfId } });
  await prisma.fileTextPage.deleteMany({ where: { fileId: projPdfId } });
  await prisma.project.update({ where: { id: openProjId }, data: { visibility: 'secret' } });
  invalidateProjectScope();
  try {
    await index.reindexProjectVisibilityCascade(openProjId);
    const afterCascade = await prisma.$queryRaw<
      Array<{
        confidential: boolean;
        ai_excluded: boolean;
        body: string;
        attachment_file_ids: string[];
      }>
    >`SELECT confidential, ai_excluded, body, attachment_file_ids FROM search_documents WHERE source_type = 'file' AND source_id = ${projPdfId}::uuid`;
    expect(afterCascade[0]).toEqual({
      confidential: true,
      ai_excluded: true,
      body: '',
      attachment_file_ids: [],
    });
  } finally {
    await prisma.project.update({ where: { id: openProjId }, data: { visibility: 'open' } });
    invalidateProjectScope();
    await index.reindexProjectVisibilityCascade(openProjId);
  }
}
