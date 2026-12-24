/* eslint-disable nodus-internal/max-lines-warn -- комплексный интеграционный сценарий #1833 на общей фикстуре БД */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { AuthUser, SearchResponse } from '@nodus/contracts';

import { Prisma } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/core/database/prisma.service.js';
import type { SearchIndexService } from '../../src/modules/search/search-index.service.js';
import { assertFileCascadePurgesSearchDoc } from './search-file-cascade.integration.helper.js';

/** Аргументы интеграционного сценария #1833 (ранжирование instant, проектные чаты и сущность `file`). */
export interface SearchRankingFilesScenarioCtx {
  prisma: PrismaService;
  index: SearchIndexService;
  alice: AuthUser;
  bob: AuthUser;
  carol: AuthUser;
  dave: AuthUser;
  openProjectId: string;
  secretProjectId: string;
  secretTaskId: string;
  confLetterId: string;
  runTag: string;
  run: (actor: AuthUser, patch: Record<string, unknown>) => Promise<SearchResponse>;
  idsOf: (res: SearchResponse, type: SearchResponse['items'][number]['type']) => string[];
  invalidateProjectScope: () => void;
}

/**
 * Комплексный интеграционный сценарий на реальном PostgreSQL (#1833):
 * 1. Открытые `project_chat`, `project_node` и самостоятельный `project_channel` без `projectId`
 *    индексируются с `confidential=false`, а каскад `open ↔ secret` синхронно закрывает/открывает их.
 * 2. Новая формула `instant`-поиска ставит свежее короткое сообщение в чате строго выше
 *    старого сообщения 2025 г. с 12 повторениями слова в PDF-вложении (кейс «материалы»).
 * 3. Сущность `file` ищет по имени, токенам имени, расширению и OCR-страницам `file_text_pages`,
 *    при этом строго изолирует права (личные чаты, секретные проекты, конфиденциальные письма,
 *    `excludeConfidential` и выбор только видимого контекста при пересылке файла).
 */
export async function runSearchRankingFilesScenario(
  ctx: SearchRankingFilesScenarioCtx,
): Promise<void> {
  const {
    prisma,
    index,
    alice,
    bob,
    carol,
    dave,
    openProjectId,
    secretProjectId,
    runTag,
    run,
    idsOf,
  } = ctx;
  const tag = runTag.toLowerCase();

  // --- 1. Беседы: открытый project_chat, project_node, самостоятельный канал и секретный project_chat ---
  const openProjChatId = randomUUID();
  const openProjNodeConvId = randomUUID();
  const standaloneChanId = randomUUID();
  const secretProjChatId = randomUUID();
  const privateDmId = randomUUID();
  const [dmMin, dmMax] = alice.id < carol.id ? [alice.id, carol.id] : [carol.id, alice.id];

  await prisma.conversation.createMany({
    data: [
      {
        id: openProjChatId,
        type: 'project_chat',
        title: `Чат открытого проекта ${tag}`,
        projectId: openProjectId,
        permissions: {},
        createdBy: alice.id,
        lastSeq: 1n,
      },
      {
        id: openProjNodeConvId,
        type: 'project_node',
        title: `Чат папки проекта ${tag}`,
        projectId: openProjectId,
        nodeId: randomUUID(),
        permissions: {},
        createdBy: alice.id,
        lastSeq: 1n,
      },
      {
        id: standaloneChanId,
        type: 'project_channel',
        title: `Замечания Нодуса ${tag}`,
        projectId: null,
        visibility: 'open',
        permissions: {},
        createdBy: alice.id,
        lastSeq: 3n,
      },
      {
        id: secretProjChatId,
        type: 'project_chat',
        title: `Секретный чат ${tag}`,
        projectId: secretProjectId,
        permissions: {},
        createdBy: alice.id,
        lastSeq: 1n,
      },
      {
        id: privateDmId,
        type: 'direct',
        title: null,
        userMin: dmMin,
        userMax: dmMax,
        permissions: {},
        createdBy: alice.id,
        lastSeq: 1n,
      },
    ],
  });

  await prisma.conversationMember.createMany({
    data: [
      { conversationId: openProjChatId, userId: alice.id, role: 'owner' },
      { conversationId: openProjChatId, userId: bob.id, role: 'member' },
      { conversationId: openProjNodeConvId, userId: alice.id, role: 'owner' },
      { conversationId: standaloneChanId, userId: alice.id, role: 'owner' },
      { conversationId: standaloneChanId, userId: bob.id, role: 'member' },
      { conversationId: secretProjChatId, userId: bob.id, role: 'owner' },
      { conversationId: privateDmId, userId: alice.id, role: 'member' },
      { conversationId: privateDmId, userId: carol.id, role: 'member' },
    ],
  });

  // --- 2. Файлы для ранжирования и вкладки «Файлы» ---
  const oldPdfFileId = randomUUID();
  const openChatPdfId = randomUUID();
  const privateDmFileId = randomUUID();
  const secretProjFileId = randomUUID();
  const confLetterFileId = randomUUID();

  await prisma.fileObject.createMany({
    data: [
      {
        id: oldPdfFileId,
        ownerId: bob.id,
        bucket: 'nodus',
        key: `files/${tag}/old-report.pdf`,
        version: 1,
        name: `Архив_отчёт_${tag}.pdf`,
        mime: 'application/pdf',
        size: 120_000,
        scanStatus: 'clean',
        createdAt: new Date('2025-05-10T09:00:00.000Z'),
      },
      {
        id: openChatPdfId,
        ownerId: alice.id,
        bucket: 'nodus',
        key: `files/${tag}/smeta.pdf`,
        version: 1,
        name: `Smeta_Materialy_${tag}.pdf`,
        mime: 'application/pdf',
        size: 48_120,
        scanStatus: 'clean',
        createdAt: new Date(),
      },
      {
        id: privateDmFileId,
        ownerId: alice.id,
        bucket: 'nodus',
        key: `files/${tag}/private-dm.xlsx`,
        version: 1,
        name: `ЛичныйРасчёт_${tag}.xlsx`,
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 14_300,
        scanStatus: 'clean',
        createdAt: new Date(),
      },
      {
        id: secretProjFileId,
        ownerId: alice.id,
        bucket: 'nodus',
        key: `files/${tag}/secret-proj.pdf`,
        version: 1,
        name: `СекретСмета_${tag}.pdf`,
        mime: 'application/pdf',
        size: 32_000,
        scanStatus: 'clean',
        createdAt: new Date(),
      },
      {
        id: confLetterFileId,
        ownerId: alice.id,
        bucket: 'nodus',
        key: `files/${tag}/conf-letter.docx`,
        version: 1,
        name: `КонфПисьмо_${tag}.docx`,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 21_500,
        scanStatus: 'clean',
        createdAt: new Date(),
      },
    ],
  });

  // OCR-страницы: 12 повторений слова «материалы» в старом PDF 2025 г. и уникальный маркер на стр. 3 открытого PDF.
  const repeatedMaterials = Array.from(
    { length: 12 },
    (_, i) => `Раздел ${i + 1}: строительные материалы${tag} и спецификация материалов${tag}.`,
  ).join(' ');
  await prisma.fileTextExtract.createMany({
    data: [
      {
        fileId: oldPdfFileId,
        version: 1,
        kind: 'pdf',
        pages: [{ page: 1, text: repeatedMaterials }],
        totalPages: 1,
        chars: repeatedMaterials.length,
        ocrStatus: 'ready',
      },
      {
        fileId: openChatPdfId,
        version: 1,
        kind: 'pdf',
        pages: [{ page: 3, text: `Детализация на третьей странице: спецкодфайла${tag}` }],
        totalPages: 5,
        chars: 60,
        ocrStatus: 'ready',
      },
    ],
  });
  await prisma.fileTextPage.createMany({
    data: [
      {
        fileId: oldPdfFileId,
        page: 1,
        version: 1,
        text: repeatedMaterials,
        source: 'native',
        ocrStatus: 'ready',
      },
      {
        fileId: openChatPdfId,
        page: 3,
        version: 1,
        text: `Детализация на третьей странице: спецкодфайла${tag}`,
        source: 'native',
        ocrStatus: 'ready',
      },
    ],
  });

  // --- 3. Сообщения и привязки файлов к задачам/письмам ---
  const openProjMsgId = randomUUID();
  const openNodeMsgId = randomUUID();
  const secretProjMsgId = randomUUID();
  const oldPdfMsgId = randomUUID();
  const freshTextMsgId = randomUUID();
  const openFileMsgId = randomUUID();
  const dmFileMsgId = randomUUID();

  await prisma.message.createMany({
    data: [
      {
        id: openProjMsgId,
        conversationId: openProjChatId,
        clientMessageId: randomUUID(),
        seq: 1n,
        authorId: alice.id,
        text: `Открытый проектный чат маркерпроекта${tag}`,
        createdAt: new Date(),
      },
      {
        id: openNodeMsgId,
        conversationId: openProjNodeConvId,
        clientMessageId: randomUUID(),
        seq: 1n,
        authorId: alice.id,
        text: `Открытый чат папки маркерпапки${tag}`,
        createdAt: new Date(),
      },
      {
        id: secretProjMsgId,
        conversationId: secretProjChatId,
        clientMessageId: randomUUID(),
        seq: 1n,
        authorId: alice.id,
        text: `Секретный проектный чат маркерсекрета${tag}`,
        createdAt: new Date(),
      },
      {
        id: oldPdfMsgId,
        conversationId: standaloneChanId,
        clientMessageId: randomUUID(),
        seq: 1n,
        authorId: bob.id,
        text: 'Прикладываю архивный документ за 2025 год',
        createdAt: new Date('2025-05-10T09:05:00.000Z'),
      },
      {
        id: freshTextMsgId,
        conversationId: standaloneChanId,
        clientMessageId: randomUUID(),
        seq: 2n,
        authorId: alice.id,
        text: `Предоставьте подтверждающие материалы${tag}, если столкнулись с таким`,
        createdAt: new Date(),
      },
      {
        id: openFileMsgId,
        conversationId: standaloneChanId,
        clientMessageId: randomUUID(),
        seq: 3n,
        authorId: alice.id,
        text: 'Выложила актуальную смету в канал',
        createdAt: new Date(),
      },
      {
        id: dmFileMsgId,
        conversationId: privateDmId,
        clientMessageId: randomUUID(),
        seq: 1n,
        authorId: alice.id,
        text: 'Отправляю личный расчёт',
        createdAt: new Date(),
      },
    ],
  });

  await prisma.messageAttachment.createMany({
    data: [
      {
        messageId: oldPdfMsgId,
        fileId: oldPdfFileId,
        ownerId: bob.id,
        kind: 'file',
        name: `Архив_отчёт_${tag}.pdf`,
        mime: 'application/pdf',
        size: 120_000,
      },
      {
        messageId: openFileMsgId,
        fileId: openChatPdfId,
        ownerId: alice.id,
        kind: 'file',
        name: `Smeta_Materialy_${tag}.pdf`,
        mime: 'application/pdf',
        size: 48_120,
      },
      {
        messageId: dmFileMsgId,
        fileId: privateDmFileId,
        ownerId: alice.id,
        kind: 'file',
        name: `ЛичныйРасчёт_${tag}.xlsx`,
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 14_300,
      },
    ],
  });

  await prisma.taskAttachment.create({
    data: { taskId: ctx.secretTaskId, fileId: secretProjFileId, uploadedById: alice.id },
  });
  await prisma.letterAttachment.create({
    data: {
      letterId: ctx.confLetterId,
      fileId: confLetterFileId,
      role: 'attachment',
      sortOrder: 1,
    },
  });

  // Индексируем сообщения, задачу, письмо (связанные `file` доиндексируются автоматически через `linkedFileIds`!).
  await index.indexIds('message', [
    openProjMsgId,
    openNodeMsgId,
    secretProjMsgId,
    oldPdfMsgId,
    freshTextMsgId,
    openFileMsgId,
    dmFileMsgId,
  ]);
  await index.indexIds('task', [ctx.secretTaskId]);
  await index.indexIds('letter', [ctx.confLetterId]);

  // --- Проверка A (#1833): confidential=false у открытых project_chat/project_node/канала без проекта ---
  const flagRows = await prisma.$queryRaw<
    Array<{ source_id: string; confidential: boolean; ai_excluded: boolean }>
  >(Prisma.sql`
    SELECT source_id, confidential, ai_excluded
    FROM search_documents
    WHERE source_type = 'message'
      AND source_id = ANY(${[openProjMsgId, openNodeMsgId, freshTextMsgId, secretProjMsgId]}::uuid[])
  `);
  const byId = new Map(flagRows.map((r) => [r.source_id, r]));
  expect(byId.get(openProjMsgId)).toMatchObject({ confidential: false, ai_excluded: false });
  expect(byId.get(openNodeMsgId)).toMatchObject({ confidential: false, ai_excluded: false });
  expect(byId.get(freshTextMsgId)).toMatchObject({ confidential: false, ai_excluded: false });
  expect(byId.get(secretProjMsgId)).toMatchObject({ confidential: true, ai_excluded: true });

  // excludeConfidential='true' пропускает открытый project_chat/project_node, но режет секретный project_chat.
  const openSemantic = await run(alice, { q: `маркерпроекта${tag}`, excludeConfidential: 'true' });
  expect(idsOf(openSemantic, 'message')).toContain(openProjMsgId);
  // Участник секретного проекта (bob) находит свой project_chat в instant, но не в semantic/excludeConfidential.
  const secretInstant = await run(bob, { q: `маркерсекрета${tag}` });
  expect(idsOf(secretInstant, 'message')).toContain(secretProjMsgId);
  const secretSemantic = await run(bob, { q: `маркерсекрета${tag}`, excludeConfidential: 'true' });
  expect(idsOf(secretSemantic, 'message')).not.toContain(secretProjMsgId);
  // Посторонний (carol) не видит секретный project_chat даже в instant.
  const secretStranger = await run(carol, { q: `маркерсекрета${tag}` });
  expect(idsOf(secretStranger, 'message')).not.toContain(secretProjMsgId);

  // Каскад смены видимости проекта open → secret → open переиндексирует project_chat и project_node.
  await prisma.project.update({ where: { id: openProjectId }, data: { visibility: 'secret' } });
  ctx.invalidateProjectScope();
  await index.reindexProjectVisibilityCascade(openProjectId);
  const afterSecret = await run(alice, { q: `маркерпроекта${tag}`, excludeConfidential: 'true' });
  expect(idsOf(afterSecret, 'message')).not.toContain(openProjMsgId);
  const afterSecretNode = await run(alice, { q: `маркерпапки${tag}`, excludeConfidential: 'true' });
  expect(idsOf(afterSecretNode, 'message')).not.toContain(openNodeMsgId);

  await prisma.project.update({ where: { id: openProjectId }, data: { visibility: 'open' } });
  ctx.invalidateProjectScope();
  await index.reindexProjectVisibilityCascade(openProjectId);
  const afterReopen = await run(alice, { q: `маркерпроекта${tag}`, excludeConfidential: 'true' });
  expect(idsOf(afterReopen, 'message')).toContain(openProjMsgId);

  // --- Проверка B (ранжирование instant): свежее короткое сообщение #1 выше старого PDF 2025 ---
  const singleWord = await run(alice, { q: `материалы${tag}`, types: ['message'] });
  const msgIds = idsOf(singleWord, 'message');
  expect(msgIds[0]).toBe(freshTextMsgId);
  expect(msgIds).toContain(oldPdfMsgId);

  // Тот же приоритет работает и для коллеги (bob — не автор свежего сообщения!).
  const singleWordBob = await run(bob, { q: `материалы${tag}`, types: ['message'] });
  expect(idsOf(singleWordBob, 'message')[0]).toBe(freshTextMsgId);

  const phraseRes = await run(alice, { q: `подтверждающие материалы${tag}`, types: ['message'] });
  expect(phraseRes.items[0]?.id).toBe(freshTextMsgId);
  expect(phraseRes.items[0]?.snippet).not.toContain('[стр.');

  // --- Проверка C (сущность `file` и нулевые утечки прав) ---
  // 1. Поиск по токену имени (`Smeta_Materialy_<tag>.pdf`) и по OCR-странице (`спецкодфайла<tag>`).
  const byFileName = await run(bob, { q: `Materialy_${tag}`, types: ['file'] });
  expect(idsOf(byFileName, 'file')).toContain(openChatPdfId);
  const fileHit = byFileName.items.find((i) => i.type === 'file' && i.id === openChatPdfId);
  expect(fileHit && fileHit.type === 'file' ? fileHit.meta.ext : null).toBe('pdf');
  expect(fileHit && fileHit.type === 'file' ? fileHit.meta.contextLabel : '').toContain(
    `Замечания Нодуса ${tag}`,
  );

  const byOcrPage = await run(bob, { q: `спецкодфайла${tag}`, types: ['file'] });
  expect(idsOf(byOcrPage, 'file')).toContain(openChatPdfId);
  const ocrHit = byOcrPage.items.find((i) => i.type === 'file' && i.id === openChatPdfId);
  expect(ocrHit?.matchMeta?.page).toBe(3);

  // 2. Утечки прав: посторонние не видят файлы чужого личного чата, секретного проекта и конфиденциального письма.
  const leakCases: ReadonlyArray<[string, string, AuthUser, AuthUser]> = [
    [`ЛичныйРасчёт_${tag}`, privateDmFileId, alice, bob],
    [`СекретСмета_${tag}`, secretProjFileId, bob, carol],
    [`КонфПисьмо_${tag}`, confLetterFileId, alice, dave],
  ];
  for (const [q, fileId, allowedUser, forbiddenUser] of leakCases) {
    const allowedRes = await run(allowedUser, { q, types: ['file'] });
    expect(idsOf(allowedRes, 'file')).toContain(fileId);

    const forbiddenRes = await run(forbiddenUser, { q, types: ['file'] });
    expect(idsOf(forbiddenRes, 'file')).not.toContain(fileId);
    expect(forbiddenRes.facets.types.file ?? 0).toBe(0);
  }

  // 3. ADR-0050: при excludeConfidential='true' конфиденциальные/секретные файлы не утекают даже участнику.
  const bobSecretSemantic = await run(bob, {
    q: `СекретСмета_${tag}`,
    types: ['file'],
    excludeConfidential: 'true',
  });
  expect(idsOf(bobSecretSemantic, 'file')).not.toContain(secretProjFileId);
  const aliceConfSemantic = await run(alice, {
    q: `КонфПисьмо_${tag}`,
    types: ['file'],
    excludeConfidential: 'true',
  });
  expect(idsOf(aliceConfSemantic, 'file')).not.toContain(confLetterFileId);
  const aliceOpenSemantic = await run(alice, {
    q: `Materialy_${tag}`,
    types: ['file'],
    excludeConfidential: 'true',
  });
  expect(idsOf(aliceOpenSemantic, 'file')).toContain(openChatPdfId);

  // 4. Пересланный файл (личный чат alice↔carol + открытый канал): bob видит файл,
  // но его contextLabel — строго видимый ему открытый канал, без утечки чужого DM.
  const forwardedMsgId = randomUUID();
  await prisma.message.create({
    data: {
      id: forwardedMsgId,
      conversationId: standaloneChanId,
      clientMessageId: randomUUID(),
      seq: 4n,
      authorId: alice.id,
      text: 'Пересылаю расчёт в общий канал',
      createdAt: new Date(),
    },
  });
  await prisma.messageAttachment.create({
    data: {
      messageId: forwardedMsgId,
      fileId: privateDmFileId,
      ownerId: alice.id,
      kind: 'file',
      name: `ЛичныйРасчёт_${tag}.xlsx`,
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 14_300,
    },
  });
  await index.indexIds('message', [forwardedMsgId]);

  const bobForwarded = await run(bob, { q: `ЛичныйРасчёт_${tag}`, types: ['file'] });
  expect(idsOf(bobForwarded, 'file')).toContain(privateDmFileId);
  const fwdHit = bobForwarded.items.find((i) => i.type === 'file' && i.id === privateDmFileId);
  expect(fwdHit && fwdHit.type === 'file' ? fwdHit.meta.conversationId : null).toBe(
    standaloneChanId,
  );
  expect(fwdHit && fwdHit.type === 'file' ? fwdHit.meta.contextLabel : '').toContain(
    `Замечания Нодуса ${tag}`,
  );

  // 5. Критический регрессионный тест ADR-0050 (#1833): монотонность source_updated_at при каскаде open → secret.
  await assertFileCascadePurgesSearchDoc({
    prisma,
    index,
    aliceId: alice.id,
    openProjId: ctx.openProjectId,
    openProjChatId,
    tag,
    invalidateProjectScope: ctx.invalidateProjectScope,
  });
}
