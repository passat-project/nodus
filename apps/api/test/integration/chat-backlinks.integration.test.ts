/* eslint-disable nodus-internal/max-lines-warn -- единая интеграционная сцена обратных ссылок (#1395): send/edit/delete/batchDelete/forward, двойной замок приватности, курсор и превью папки */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHAT_EVENTS, Permission, SYSTEM_FIELD_IDS, type AuthUser } from '@nodus/contracts';

import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { BacklinksService } from '../../src/modules/chat/backlinks/backlinks.service.js';
import { MessageActionsService } from '../../src/modules/chat/messages/message-actions.service.js';
import { MessagesDeleteService } from '../../src/modules/chat/messages/messages-delete.service.js';
import { MessagesService } from '../../src/modules/chat/messages/messages.service.js';
import { ProjectNodePreviewController } from '../../src/modules/projects/project-node-preview.controller.js';
import { ensureTestDatabase } from './test-db.js';

const RUN = randomUUID().slice(0, 8);

/**
 * Интеграционный контур обратных ссылок и превью папок (#1395, Пакет 2):
 * проверяет все 4 транзакции записи (`send`, `edit`, `delete`/`batchDelete`, `forward`),
 * двойной замок приватности (`assertTargetVisible` 404 без оракула + `readableConversationIds`),
 * `created_at = message.createdAt`, курсорную пагинацию, события `chat.backlinks_changed`
 * и `GET /projects/nodes/:nodeId` (`ProjectNodePreviewController`).
 */
describe('Обратные ссылки и превью папок (#1395)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let flags: FeatureFlagService;
  let messages: MessagesService;
  let messagesDelete: MessagesDeleteService;
  let actions: MessageActionsService;
  let backlinks: BacklinksService;
  let nodePreview: ProjectNodePreviewController;

  let alice: AuthUser;
  let bob: AuthUser;
  let carol: AuthUser;

  const ids = {
    projectType: randomUUID(),
    nodeKind: randomUUID(),
    openProject: randomUUID(),
    secretProject: randomUUID(),
    openNode: randomUUID(),
    secretNode: randomUUID(),
    openTask: randomUUID(),
    confidentialTask: randomUUID(),
    groupConv: randomUUID(),
    directConv: randomUUID(),
    targetConv: randomUUID(),
  };

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '2';
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();
    prisma = module.get(PrismaService);
    flags = module.get(FeatureFlagService);
    messages = module.get(MessagesService);
    messagesDelete = module.get(MessagesDeleteService);
    actions = module.get(MessageActionsService);
    backlinks = module.get(BacklinksService);
    nodePreview = module.get(ProjectNodePreviewController);

    for (const flag of ['tasks', 'projects', 'correspondence', 'chat']) {
      await flags.setEnabled(flag, true);
    }

    const mkUser = async (name: string) =>
      prisma.user.create({
        data: {
          email: `backlinks-it-${RUN}-${name.toLowerCase()}@example.test`,
          passwordHash: 'x',
          lastName: name,
          firstName: 'Тест',
          displayName: `${name} ${RUN}`,
        },
        select: { id: true, email: true, displayName: true },
      });
    const [a, b, c] = await Promise.all([mkUser('Alice'), mkUser('Bob'), mkUser('Carol')]);
    alice = { ...a, permissions: [Permission.TASK_VIEW_ALL] };
    bob = { ...b, permissions: [] };
    carol = { ...c, permissions: [] };

    await prisma.projectType.create({
      data: {
        id: ids.projectType,
        name: `Тип BL ${RUN}`,
        workflowId: '51000000-0000-4000-8000-000000000001',
      },
    });
    await prisma.project.create({
      data: {
        id: ids.openProject,
        name: `Открытый проект BL ${RUN}`,
        typeId: ids.projectType,
        workflowId: '51000000-0000-4000-8000-000000000001',
        stageId: '51000000-0000-4000-8100-000000000001',
        managerId: alice.id,
        creatorId: alice.id,
        visibility: 'open',
      },
    });
    await prisma.project.create({
      data: {
        id: ids.secretProject,
        name: `Секретный проект BL ${RUN}`,
        typeId: ids.projectType,
        workflowId: '51000000-0000-4000-8000-000000000001',
        stageId: '51000000-0000-4000-8100-000000000001',
        managerId: bob.id,
        creatorId: bob.id,
        visibility: 'secret',
      },
    });
    await prisma.projectParticipant.create({
      data: { projectId: ids.secretProject, userId: bob.id, source: 'manager' },
    });

    await prisma.nodeKind.create({
      data: {
        id: ids.nodeKind,
        name: `Раздел BL ${RUN}`,
        icon: 'folder',
        color: 'blue',
      },
    });
    await prisma.projectNode.create({
      data: {
        id: ids.openNode,
        projectId: ids.openProject,
        kindId: ids.nodeKind,
        name: `Папка открытая ${RUN}`,
        order: 'a0',
        customFields: { [SYSTEM_FIELD_IDS.nodeCode]: `АР-${RUN}` },
      },
    });
    await prisma.projectNode.create({
      data: {
        id: ids.secretNode,
        projectId: ids.secretProject,
        kindId: ids.nodeKind,
        name: `Папка секретная ${RUN}`,
        order: 'a0',
        customFields: {},
      },
    });

    const taskBase = {
      typeId: randomUUID(),
      workflowId: randomUUID(),
      stageId: randomUUID(),
      systemState: 'open',
      stageOrder: 'a0',
    };
    await prisma.task.create({
      data: {
        ...taskBase,
        id: ids.openTask,
        title: `Открытая задача BL ${RUN}`,
        creatorId: alice.id,
        assigneeId: bob.id,
        projectId: ids.openProject,
      },
    });
    await prisma.task.create({
      data: {
        ...taskBase,
        id: ids.confidentialTask,
        title: `Секретная задача BL ${RUN}`,
        creatorId: bob.id,
        assigneeId: bob.id,
        confidential: true,
      },
    });

    // Общий групповой чат (Alice, Bob, Carol), личка (Alice ↔ Bob), второй чат (Alice, Carol).
    await prisma.conversation.create({
      data: {
        id: ids.groupConv,
        type: 'group',
        title: `Общая группа ${RUN}`,
        createdBy: alice.id,
        permissions: {},
        members: {
          create: [
            { userId: alice.id, role: 'owner' },
            { userId: bob.id, role: 'member' },
            { userId: carol.id, role: 'member' },
          ],
        },
      },
    });
    const [userMin, userMax] = [alice.id, bob.id].sort();
    await prisma.conversation.create({
      data: {
        id: ids.directConv,
        type: 'direct',
        userMin,
        userMax,
        createdBy: alice.id,
        permissions: {},
        members: {
          create: [
            { userId: alice.id, role: 'member' },
            { userId: bob.id, role: 'member' },
          ],
        },
      },
    });
    await prisma.conversation.create({
      data: {
        id: ids.targetConv,
        type: 'group',
        title: `Пересылка ${RUN}`,
        createdBy: alice.id,
        permissions: {},
        members: {
          create: [
            { userId: alice.id, role: 'owner' },
            { userId: carol.id, role: 'member' },
          ],
        },
      },
    });
  }, 60_000);

  afterAll(async () => {
    await module?.close();
  });

  it('ProjectNodePreviewController: отдаёт превью с кодом из атрибута и 404 чужому на секретный проект', async () => {
    const open = await nodePreview.getPreview(ids.openNode, carol);
    expect(open).toMatchObject({
      id: ids.openNode,
      projectId: ids.openProject,
      name: `Папка открытая ${RUN}`,
      code: `АР-${RUN}`,
    });

    const bobSecret = await nodePreview.getPreview(ids.secretNode, bob);
    expect(bobSecret.id).toBe(ids.secretNode);

    await expect(nodePreview.getPreview(ids.secretNode, carol)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('send, edit (текст без смены ссылок + смена ссылок), delete, batchDelete, forward и outbox', async () => {
    // 1. Отправка сообщения с portal://task и ?cards=project_node — создаёт рёбра и шлёт chat.backlinks_changed.
    const sent = await messages.send(
      alice,
      ids.groupConv,
      {
        text: `Смотрим задачу portal://task/${ids.openTask} и папку https://nodus.by/projects?cards=project_node:${ids.openNode}`,
        attachmentIds: [],
      },
      `send-1-${RUN}`,
    );

    const edgesAfterSend = await prisma.messageEntityMention.findMany({
      where: { messageId: sent.message.id },
      orderBy: { entityKind: 'asc' },
    });
    expect(edgesAfterSend).toHaveLength(2);
    expect(edgesAfterSend.map((e) => [e.entityKind, e.entityId, e.source])).toEqual([
      ['project_node', ids.openNode, 'manual'],
      ['task', ids.openTask, 'manual'],
    ]);
    // createdAt ребра строго совпадает с createdAt сообщения.
    expect(edgesAfterSend[0]?.createdAt.getTime()).toBe(sent.message.createdAt.getTime());

    // В outbox (`events`) появилось событие `chat.backlinks_changed`.
    const outboxAfterSend = await prisma.event.findFirst({
      where: {
        type: CHAT_EVENTS.BACKLINKS_CHANGED,
        aggregateId: ids.groupConv,
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(outboxAfterSend).not.toBeNull();

    // 2. Правка текста БЕЗ смены ссылок: рёбра сохраняются, сниппет обновляется, событие снова эмитится.
    const countEventsBeforeEdit = await prisma.event.count({
      where: { type: CHAT_EVENTS.BACKLINKS_CHANGED, aggregateId: ids.groupConv },
    });
    await messages.edit(alice.id, ids.groupConv, sent.message.id, {
      text: `Обновлённый текст про portal://task/${ids.openTask} и https://nodus.by/projects?cards=project_node:${ids.openNode}`,
    });
    const countEventsAfterEdit = await prisma.event.count({
      where: { type: CHAT_EVENTS.BACKLINKS_CHANGED, aggregateId: ids.groupConv },
    });
    expect(countEventsAfterEdit).toBeGreaterThan(countEventsBeforeEdit);

    const listAfterEdit = await backlinks.list(carol, {
      entityKind: 'task',
      entityId: ids.openTask,
      limit: 20,
    });
    expect(listAfterEdit.items[0]?.snippet).toContain('Обновлённый текст');

    // 3. Правка со снятием ссылки на папку и добавлением ссылки на проект.
    await messages.edit(alice.id, ids.groupConv, sent.message.id, {
      text: `Теперь только portal://task/${ids.openTask} и portal://project/${ids.openProject}`,
    });
    expect((await backlinks.count(carol, 'project_node', ids.openNode)).count).toBe(0);
    expect((await backlinks.count(carol, 'project', ids.openProject)).count).toBe(1);

    // 4. Пересылка сообщения + комментарий со ссылкой: копия и комментарий создают свои рёбра.
    const fwd = await actions.forward(
      alice,
      ids.targetConv,
      {
        sourceConversationId: ids.groupConv,
        messageIds: [sent.message.id],
        comment: `Комментарий к portal://project_node/${ids.openNode}`,
      },
      `fwd-1-${RUN}`,
    );
    expect(fwd.rows).toHaveLength(2);
    expect((await backlinks.count(carol, 'task', ids.openTask)).count).toBe(2);
    expect((await backlinks.count(carol, 'project_node', ids.openNode)).count).toBe(1);

    // 5. Курсорная пагинация (limit: 1): обе ссылки на openTask без дублей и потерь, новые сверху.
    const page1 = await backlinks.list(carol, {
      entityKind: 'task',
      entityId: ids.openTask,
      limit: 1,
    });
    expect(page1.items).toHaveLength(1);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await backlinks.list(carol, {
      entityKind: 'task',
      entityId: ids.openTask,
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.messageId).not.toBe(page1.items[0]?.messageId);
    expect(new Date(page1.items[0]!.createdAt).getTime()).toBeGreaterThanOrEqual(
      new Date(page2.items[0]!.createdAt).getTime(),
    );

    // 6. Удаление одного и batchDelete убирают рёбра.
    await messagesDelete.delete(alice.id, ids.groupConv, sent.message.id, alice.permissions);
    expect((await backlinks.count(carol, 'task', ids.openTask)).count).toBe(1);
    await messagesDelete.batchDelete(
      alice.id,
      ids.targetConv,
      fwd.rows.map((r) => r.id),
      alice.permissions,
    );
    expect((await backlinks.count(carol, 'task', ids.openTask)).count).toBe(0);
    expect((await backlinks.count(carol, 'project_node', ids.openNode)).count).toBe(0);
  });

  it('двойной замок приватности: личка скрыта от посторонних, скрытая цель — 404 без оракула', async () => {
    // Сообщение в личке Alice ↔ Bob ссылается на открытую задачу (которую видит и Carol).
    await messages.send(
      alice,
      ids.directConv,
      {
        text: `Лично для Боба про portal://task/${ids.openTask}`,
        attachmentIds: [],
      },
      `dm-1-${RUN}`,
    );

    // Замок 2: Alice и Bob видят 1 обратную ссылку, а посторонний Carol — строго 0.
    expect((await backlinks.count(alice, 'task', ids.openTask)).count).toBe(1);
    expect((await backlinks.count(bob, 'task', ids.openTask)).count).toBe(1);
    expect((await backlinks.count(carol, 'task', ids.openTask)).count).toBe(0);
    const carolList = await backlinks.list(carol, {
      entityKind: 'task',
      entityId: ids.openTask,
      limit: 20,
    });
    expect(carolList.items).toHaveLength(0);

    // Замок 1: скрытая цель (конфиденциальная задача и папка секретного проекта) → 404 для Carol.
    await expect(backlinks.count(carol, 'task', ids.confidentialTask)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      backlinks.list(carol, { entityKind: 'task', entityId: ids.confidentialTask, limit: 10 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(backlinks.count(carol, 'project_node', ids.secretNode)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(backlinks.count(carol, 'project', ids.secretProject)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    // Участник секретного проекта (Bob) получает 200 (count: 0) для своей секретной папки.
    expect((await backlinks.count(bob, 'project_node', ids.secretNode)).count).toBe(0);
  });
});
