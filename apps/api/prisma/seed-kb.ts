import { createHash } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { GUIDE_NODES } from './seed-kb-articles.js';

/**
 * Детерминированный сид стартовой базы знаний «Руководство по Nodus» и проектной БЗ (#1208).
 *
 * Идемпотентен (upsert по фиксированным UUID): повторный `prisma db seed` не создаёт дублей.
 * Не импортирует `@nodus/contracts`, чтобы сид работал в свежем клоне до сборки пакетов.
 */

const KB_GUIDE_SPACE_ID = '00000000-0000-4000-8000-00000000b001';
const KB_PROJECT_SPACE_ID = '00000000-0000-4000-8000-00000000b002';

/** Вычисляет SHA-256 контента статьи (синхронно с `computeKbContentSha`). */
function sha256(title: string, contentMarkdown: string): string {
  return createHash('sha256').update(`${title}\n${contentMarkdown}`, 'utf8').digest('hex');
}

/** Минимальная очистка Markdown для индексации стартовых статей в `search_documents`. */
function stripMarkdown(md: string): string {
  return md
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s*\[![A-Z]+\]\s*$/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_`~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);
}

/**
 * Засеивает флаг модуля `kb`, стартовую корпоративную БЗ «Руководство по Nodus»,
 * проектную БЗ для первого проекта и добавляет опубликованные статьи в `search_documents`.
 */
export async function seedKb(prisma: PrismaClient): Promise<void> {
  await prisma.featureFlag.upsert({
    where: { key: 'kb' },
    update: {},
    create: { key: 'kb', enabled: true },
  });

  const admin = await prisma.user.findFirst({
    where: { email: 'admin@nodus.by' },
    select: { id: true },
  });
  if (!admin) return;

  await prisma.kbSpace.upsert({
    where: { id: KB_GUIDE_SPACE_ID },
    update: { isSystem: true },
    create: {
      id: KB_GUIDE_SPACE_ID,
      kind: 'corporate',
      projectId: null,
      name: 'Руководство по Nodus',
      slug: 'rukovodstvo-po-nodus',
      description:
        'Системная база знаний портала: как устроены модули Nodus, задачи, письма, проекты, учёт времени, чаты и ИИ-ассистент.',
      icon: 'book-open',
      tone: 1,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
      curatorId: admin.id,
      isSystem: true,
      createdById: admin.id,
    },
  });

  const now = new Date();
  for (const node of GUIDE_NODES) {
    const contentSha = sha256(node.title, node.contentMarkdown);
    const existing = await prisma.kbPage.findUnique({
      where: { id: node.id },
      select: { id: true },
    });
    if (!existing) {
      await prisma.kbPage.create({
        data: {
          id: node.id,
          spaceId: KB_GUIDE_SPACE_ID,
          parentId: node.parentId,
          kind: node.kind,
          title: node.title,
          contentMarkdown: node.contentMarkdown,
          contentSha,
          status: 'published',
          sortOrder: node.sortOrder,
          isPinned: node.isPinned,
          curatorId: admin.id,
          version: 1,
          authorId: admin.id,
          updatedById: admin.id,
          publishedAt: now,
        },
      });
      await prisma.kbPageRevision.create({
        data: {
          id: node.id,
          pageId: node.id,
          version: 1,
          title: node.title,
          contentMarkdown: node.contentMarkdown,
          status: 'published',
          changeNote: 'Стартовая версия руководства',
          authorId: admin.id,
        },
      });
    }

    if (node.kind === 'page') {
      await upsertSearchDoc(prisma, {
        pageId: node.id,
        spaceId: KB_GUIDE_SPACE_ID,
        spaceKind: 'corporate',
        projectId: null,
        title: node.title,
        body: stripMarkdown(node.contentMarkdown),
        keywords: node.pathLabel,
        pathLabel: node.pathLabel,
        authorId: admin.id,
        now,
      });
    }
  }

  await seedFirstProjectKb(prisma, admin.id, now);
}

/** Создаёт проектную БЗ для первого открытого неархивного проекта и привязывает «Руководство по Nodus». */
async function seedFirstProjectKb(prisma: PrismaClient, adminId: string, now: Date): Promise<void> {
  const firstProject = await prisma.project.findFirst({
    where: { visibility: 'open', status: { not: 'archived' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true },
  });
  if (!firstProject) return;

  const existingProjectSpace = await prisma.kbSpace.findFirst({
    where: { kind: 'project', projectId: firstProject.id },
    select: { id: true },
  });
  if (existingProjectSpace) return;

  const projectPageId = '00000000-0000-4000-8000-00000000b401';
  const projectPageBody = `## Вводные по проекту «${firstProject.name}»\n\nЗдесь команда проекта фиксирует ключевые решения, договорённости с заказчиком и ссылки на разделы документации.\n\n> [!TIP]\n> Нажмите **«Редактировать»**, чтобы дополнить памятку, или прикрепите корпоративный справочник слева.`;
  await prisma.kbSpace.create({
    data: {
      id: KB_PROJECT_SPACE_ID,
      kind: 'project',
      projectId: firstProject.id,
      name: `База знаний: ${firstProject.name}`,
      slug: `project-${firstProject.id.slice(0, 8).toLowerCase()}`,
      description: 'Рабочая база знаний проекта: вводные, принятые решения и заметки команды.',
      icon: 'folder-kanban',
      tone: 2,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
      curatorId: adminId,
      createdById: adminId,
    },
  });
  await prisma.kbPage.create({
    data: {
      id: projectPageId,
      spaceId: KB_PROJECT_SPACE_ID,
      parentId: null,
      kind: 'page',
      title: 'Памятка команды проекта',
      contentMarkdown: projectPageBody,
      contentSha: sha256('Памятка команды проекта', projectPageBody),
      status: 'published',
      sortOrder: 0,
      isPinned: true,
      curatorId: adminId,
      version: 1,
      authorId: adminId,
      updatedById: adminId,
      publishedAt: now,
    },
  });
  await prisma.kbPageRevision.create({
    data: {
      id: projectPageId,
      pageId: projectPageId,
      version: 1,
      title: 'Памятка команды проекта',
      contentMarkdown: projectPageBody,
      status: 'published',
      changeNote: 'Стартовая страница проектной БЗ',
      authorId: adminId,
    },
  });
  await prisma.kbProjectLink.upsert({
    where: { projectId_spaceId: { projectId: firstProject.id, spaceId: KB_GUIDE_SPACE_ID } },
    update: {},
    create: {
      projectId: firstProject.id,
      spaceId: KB_GUIDE_SPACE_ID,
      createdById: adminId,
    },
  });
  await upsertSearchDoc(prisma, {
    pageId: projectPageId,
    spaceId: KB_PROJECT_SPACE_ID,
    spaceKind: 'project',
    projectId: firstProject.id,
    title: 'Памятка команды проекта',
    body: stripMarkdown(projectPageBody),
    keywords: firstProject.name,
    pathLabel: '',
    authorId: adminId,
    now,
  });
}

/** Идемпотентный upsert стартовой статьи БЗ в таблицу `search_documents`. */
async function upsertSearchDoc(
  prisma: PrismaClient,
  doc: {
    pageId: string;
    spaceId: string;
    spaceKind: 'corporate' | 'project';
    projectId: string | null;
    title: string;
    body: string;
    keywords: string;
    pathLabel: string;
    authorId: string;
    now: Date;
  },
): Promise<void> {
  const payload = JSON.stringify({
    spaceId: doc.spaceId,
    spaceKind: doc.spaceKind,
    projectId: doc.projectId,
    pathLabel: doc.pathLabel,
  });
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO search_documents (
      source_type, source_id, title, body, keywords, project_id, space_id, conversation_id,
      counterparty_id, author_id, participant_ids, confidential, registered, acl_kind,
      payload, source_created_at, source_updated_at, indexed_at
    ) VALUES (
      'kb_page', ${doc.pageId}::uuid, ${doc.title}, ${doc.body}, ${doc.keywords},
      ${doc.projectId}::uuid, ${doc.spaceId}::uuid, NULL,
      NULL, ${doc.authorId}::uuid, ARRAY[]::uuid[],
      false, true, 'kb',
      ${payload}::jsonb, ${doc.now}, ${doc.now}, CURRENT_TIMESTAMP
    )
    ON CONFLICT (source_type, source_id) DO NOTHING
  `);
}
