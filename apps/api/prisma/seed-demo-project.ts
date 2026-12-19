import { randomUUID } from 'node:crypto';
import { projectSchemeOf } from '@nodus/contracts';

import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import { remapProjectSchemeIds } from '../src/modules/projects/scheme/scheme-remap.js';
import { ensureProjectWorkflowCopy } from './seed-project-workflow.js';

/**
 * Посев канала новостей компании, палитры «Марки», глобальной переменной,
 * привязки «Марки» к типу задачи и демо-договора «Пассат» (#631, #856).
 * Вынесено из `seed.ts` (I5, max-lines).
 */
export async function seedNewsChannelAndDemoProject(
  prisma: PrismaClient,
  adminId: string,
  headId: string,
  pilotIds: readonly string[],
): Promise<void> {
  // Канал новостей компании (Ф4, #1590: systemKey = 'company_news').
  const DEFAULT_NEWS_CHANNEL_ID = '00000000-0000-4000-8000-000000000c01';
  const existingNews = await prisma.conversation.findFirst({
    where: { systemKey: 'company_news' },
    select: { id: true },
  });
  const NEWS_CHANNEL_ID = existingNews?.id ?? DEFAULT_NEWS_CHANNEL_ID;
  await prisma.conversation.upsert({
    where: { id: NEWS_CHANNEL_ID },
    update: { type: 'project_channel', systemKey: 'company_news' },
    create: {
      id: NEWS_CHANNEL_ID,
      type: 'project_channel',
      systemKey: 'company_news',
      title: 'Новости компании',
      description: 'Официальные новости и объявления; обсуждение — в тредах постов.',
      visibility: 'open',
      permissions: {
        changeInfo: 'admin',
        addMembers: 'admin',
        removeMembers: 'admin',
        post: 'admin',
        manageSettings: 'owner',
      },
      createdBy: adminId,
      members: {
        create: [
          { userId: adminId, role: 'owner' },
          ...pilotIds.map((userId) => ({ userId, role: 'member' as const })),
        ],
      },
    },
  });
  for (const userId of [adminId, ...pilotIds]) {
    await prisma.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: NEWS_CHANNEL_ID, userId } },
      update: {},
      create: {
        conversationId: NEWS_CHANNEL_ID,
        userId,
        role: userId === adminId ? 'owner' : 'member',
      },
    });
  }

  // Системный общий чат компании (#1590: systemKey = 'company_general').
  const DEFAULT_GENERAL_CHAT_ID = '00000000-0000-4000-8000-000000000c02';
  const existingGeneral = await prisma.conversation.findFirst({
    where: { systemKey: 'company_general' },
    select: { id: true },
  });
  const GENERAL_CHAT_ID = existingGeneral?.id ?? DEFAULT_GENERAL_CHAT_ID;
  await prisma.conversation.upsert({
    where: { id: GENERAL_CHAT_ID },
    update: { type: 'group', systemKey: 'company_general' },
    create: {
      id: GENERAL_CHAT_ID,
      type: 'group',
      systemKey: 'company_general',
      title: 'Общий чат',
      description: 'Общий рабочий чат сотрудников компании.',
      visibility: 'open',
      permissions: {
        changeInfo: 'admin',
        addMembers: 'admin',
        removeMembers: 'admin',
        post: 'member',
        manageSettings: 'owner',
      },
      createdBy: adminId,
      members: {
        create: [
          { userId: adminId, role: 'owner' },
          ...pilotIds.map((userId) => ({ userId, role: 'member' as const })),
        ],
      },
    },
  });
  for (const userId of [adminId, ...pilotIds]) {
    await prisma.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: GENERAL_CHAT_ID, userId } },
      update: {},
      create: {
        conversationId: GENERAL_CHAT_ID,
        userId,
        role: userId === adminId ? 'owner' : 'member',
      },
    });
  }
  const newsPosts = [
    {
      id: '00000000-0000-4000-8000-000000000c11',
      seq: 1,
      authorId: adminId,
      text: 'Коллеги, добрый день! Это пилот корпоративного мессенджера Нодус. Пишите друг другу, пробуйте треды, реакции и закрепы — замечания и пожелания оставляйте прямо здесь в тредах под этим постом.',
    },
    {
      id: '00000000-0000-4000-8000-000000000c12',
      seq: 2,
      authorId: adminId,
      text: 'Регламент: одно сообщение — до 16 000 символов, вложения до 100 МБ. Если отправка не удалась, сообщение повторится автоматически и не задвоится.',
    },
    {
      id: '00000000-0000-4000-8000-000000000c13',
      seq: 3,
      authorId: headId,
      text: 'От BIM-группы: все на связи. Вопросы по пилоту собираем в тредах, живые обсуждения — в наших чатах.',
    },
  ];
  for (const post of newsPosts) {
    await prisma.message.upsert({
      where: { id: post.id },
      update: {},
      create: {
        id: post.id,
        conversationId: NEWS_CHANNEL_ID,
        seq: BigInt(post.seq),
        authorId: post.authorId,
        clientMessageId: `seed:news:${post.seq}`,
        text: post.text,
      },
    });
  }
  await prisma.conversation.updateMany({
    where: { id: NEWS_CHANNEL_ID, lastSeq: { lt: 3n } },
    data: { lastSeq: 3n, lastMessageAt: new Date() },
  });

  // Палитра цветов справочника «Марка».
  const markDictionary = await prisma.dictionary.findUnique({
    where: { code: 'set-mark' },
    select: { id: true },
  });
  if (markDictionary) {
    const PALETTE = [
      'info',
      'warning',
      'success',
      'pink',
      'neutral',
      'danger',
      'violet',
      'teal',
      'orange',
      'cyan',
    ] as const;
    const items = await prisma.dictionaryItem.findMany({
      where: { dictionaryId: markDictionary.id, color: null, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true },
      take: PALETTE.length,
    });
    for (const [index, item] of items.entries()) {
      await prisma.dictionaryItem.update({
        where: { id: item.id },
        data: { color: PALETTE[index] },
      });
    }
  }

  // Глобальная переменная «Срок мобилизации, дней».
  const globalTaken = await prisma.fieldDefinition.findFirst({
    where: { name: { equals: 'Срок мобилизации, дней', mode: 'insensitive' } },
    select: { id: true },
  });
  if (!globalTaken) {
    const [{ n }] = await prisma.$queryRaw<{ n: bigint }[]>(
      Prisma.sql`SELECT nextval('field_definitions_number_seq') AS n`,
    );
    await prisma.fieldDefinition.create({
      data: {
        number: Number(n),
        type: 'number',
        name: 'Срок мобилизации, дней',
        settings: {},
        isCompany: true,
        sortOrder: 100,
        companyValue: { create: { value: 14 } },
      },
    });
  }

  // Привязка «Марки» к типу задачи.
  const marka = await prisma.fieldDefinition.findUnique({
    where: { id: '35560000-0000-4000-8000-000000000001' },
    select: { id: true },
  });
  const taskType = await prisma.processType.findFirst({
    where: { category: 'task', archivedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  if (marka && taskType) {
    await prisma.fieldBinding.upsert({
      where: {
        definitionId_targetKind_targetId: {
          definitionId: marka.id,
          targetKind: 'process_type',
          targetId: taskType.id,
        },
      },
      update: {},
      create: { definitionId: marka.id, targetKind: 'process_type', targetId: taskType.id },
    });
  }

  // Стартовый демо-проект «Пассат» при пустой таблице проектов (со своей копией маршрута, ADR-0065).
  const projectCount = await prisma.project.count();
  const contractType = await prisma.projectType.findUnique({
    where: { id: '11111111-1111-4111-8111-111111111111' },
    select: { id: true, workflowId: true, folderTreeJson: true, schemeJson: true },
  });
  if (projectCount === 0 && contractType) {
    const projectId = randomUUID();
    const copied = await ensureProjectWorkflowCopy(
      prisma,
      projectId,
      contractType.workflowId,
      adminId,
    );
    if (copied) {
      const remappedScheme = remapProjectSchemeIds(
        projectSchemeOf(contractType.schemeJson),
        copied.stageIdMap,
        copied.transitionIdMap,
        copied.actionIdMap,
      );
      await prisma.project.create({
        data: {
          id: projectId,
          name: 'Демо-договор «Пассат»',
          typeId: contractType.id,
          workflowId: copied.workflowId,
          stageId: copied.initialStageId,
          systemState: copied.systemState,
          folderTreeJson: (contractType.folderTreeJson ?? []) as Prisma.InputJsonValue,
          schemeJson: remappedScheme as unknown as Prisma.InputJsonValue,
          managerId: adminId,
          creatorId: adminId,
          visibility: 'open',
          customFields: {
            '4b91bbe0-2d81-5ba2-8c51-93beb41da2cf': 'ПР-2026-01',
          } as unknown as Prisma.InputJsonValue,
        },
      });
    }
  }
}
