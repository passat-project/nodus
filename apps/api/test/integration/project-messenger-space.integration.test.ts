import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  conversationListItemSchema,
  ErrorCode,
  followConversationResultSchema,
  paginatedSchema,
  projectFeedCardSchema,
  projectMessengerItemSchema,
  projectNodeConversationResultSchema,
  projectNodesSummarySchema,
  sendProjectNodeMessageResultSchema,
  taskListItemSchema,
} from '@nodus/contracts';

import {
  cleanupProjectSpaceEnv,
  createSpaceNode,
  createSpaceProject,
  setupProjectSpaceEnv,
  type SpaceFixtureEnv,
} from './project-messenger-space.fixture.js';

/**
 * Интеграционная проверка пространства проекта в мессенджере (#456):
 * `project_chat`, общая «Лента» (`ASC`, ≤ 2 превью), `readOnly` → `POST /join`,
 * изоляция конфиденциальных задач (даже при `TASK_VIEW_ALL`) и секретных проектов,
 * ленивые чаты папок (`project_node`), `POST /follow`, 409 при удалении непустой
 * папки и гонка двух одновременных первых сообщений.
 */
describe.skipIf(!process.env.DATABASE_URL)('project messenger space (integration, #456)', () => {
  let env: SpaceFixtureEnv;
  let openProjectId = '';
  let secretProjectId = '';
  let folderAId = '';
  let folderBId = '';
  let projectChatId = '';
  let projectChannelId = '';
  let openTaskConvId = '';
  let confidentialTaskConvId = '';

  beforeAll(async () => {
    env = await setupProjectSpaceEnv();
    const openProj = await createSpaceProject(env, {
      name: `Объект Альфа ${env.fx.runId}`,
      memberIds: [env.bob.id, env.carol.id],
    });
    openProjectId = openProj.id;
    folderAId = await createSpaceNode(env, openProjectId, 'АР Раздел');
    folderBId = await createSpaceNode(env, openProjectId, 'КР Раздел');

    const secretProj = await createSpaceProject(env, {
      name: `Секрет ${env.fx.runId}`,
      visibility: 'secret',
      memberIds: [env.carol.id],
    });
    secretProjectId = secretProj.id;
  }, 120_000);

  afterAll(async () => {
    await cleanupProjectSpaceEnv(env);
  });

  it('project_chat: find-or-create, состав = roster, ручной POST /members → 400', async () => {
    const chatRes = await env.fx.api(
      env.alice,
      'GET',
      `/chat/conversations/by-project/${openProjectId}/chat`,
    );
    expect(chatRes.status).toBe(200);
    const chat = conversationListItemSchema.parse(await chatRes.json());
    projectChatId = chat.id;
    expect(chat.type).toBe('project_chat');
    expect(chat.project?.id).toBe(openProjectId);

    const chRes = await env.fx.api(
      env.alice,
      'GET',
      `/chat/conversations/by-project/${openProjectId}`,
    );
    expect(chRes.status).toBe(200);
    projectChannelId = conversationListItemSchema.parse(await chRes.json()).id;

    // Не-участник проекта не видит ни чат, ни канал (404 без оракула).
    expect(
      (await env.fx.api(env.dave, 'GET', `/chat/conversations/by-project/${openProjectId}/chat`))
        .status,
    ).toBe(404);

    // Ручная мутация состава `project_chat` запрещена (400).
    const addRes = await env.fx.api(
      env.alice,
      'POST',
      `/chat/conversations/${projectChatId}/members`,
      {
        body: { userIds: [env.dave.id] },
        key: `it-pchat-add-${env.fx.runId}`,
      },
    );
    expect(addRes.status).toBe(400);
  });

  it('общая «Лента» (ASC, ≤ 2 превью), readOnly → POST /join и изоляция конфиденциальной задачи', async () => {
    // Пост в Канал + 2 ответа в тред → в превью ровно [root, lastReply], hiddenCount = 1.
    const postRes = await env.fx.api(
      env.alice,
      'POST',
      `/chat/conversations/${projectChannelId}/messages`,
      {
        body: { text: 'Объявление по объекту' },
        key: `it-feed-post-${env.fx.runId}`,
      },
    );
    expect(postRes.status).toBe(201);
    const rootId = ((await postRes.json()) as { id: string }).id;
    await env.fx.api(env.bob, 'POST', `/chat/conversations/${projectChannelId}/messages`, {
      body: { text: 'Ответ 1', threadRootId: rootId },
      key: `it-feed-r1-${env.fx.runId}`,
    });
    await env.fx.api(env.carol, 'POST', `/chat/conversations/${projectChannelId}/messages`, {
      body: { text: 'Ответ 2', threadRootId: rootId },
      key: `it-feed-r2-${env.fx.runId}`,
    });

    // Открытая задача Алисы+Кэрол (Боб — участник проекта, но НЕ участник задачи).
    const openTaskRes = await env.fx.api(env.alice, 'POST', '/tasks', {
      body: { title: 'Проверить узлы АР', projectId: openProjectId, assigneeId: env.carol.id },
      key: `it-feed-ot-${env.fx.runId}`,
    });
    expect(openTaskRes.status).toBe(201);
    const openTaskId = taskListItemSchema.parse(await openTaskRes.json()).id;
    openTaskConvId = conversationListItemSchema.parse(
      await (
        await env.fx.api(env.alice, 'GET', `/chat/conversations/by-task/${openTaskId}`)
      ).json(),
    ).id;
    await env.fx.api(env.alice, 'POST', `/chat/conversations/${openTaskConvId}/messages`, {
      body: { text: 'Проверь спецификацию' },
      key: `it-feed-otm-${env.fx.runId}`,
    });

    // Конфиденциальная задача Алисы+Кэрол (у Боба есть TASK_VIEW_ALL, но он НЕ участник!).
    // В Nodus `confidential` проставляется системно (#463), поэтому выставляем флаг в БД.
    const confTaskRes = await env.fx.api(env.alice, 'POST', '/tasks', {
      body: {
        title: 'Секретная смета',
        projectId: openProjectId,
        assigneeId: env.carol.id,
      },
      key: `it-feed-ct-${env.fx.runId}`,
    });
    expect(confTaskRes.status).toBe(201);
    const confTaskId = taskListItemSchema.parse(await confTaskRes.json()).id;
    await env.fx.prisma.task.update({ where: { id: confTaskId }, data: { confidential: true } });
    confidentialTaskConvId = conversationListItemSchema.parse(
      await (
        await env.fx.api(env.alice, 'GET', `/chat/conversations/by-task/${confTaskId}`)
      ).json(),
    ).id;
    await env.fx.api(env.alice, 'POST', `/chat/conversations/${confidentialTaskConvId}/messages`, {
      body: { text: 'Секретные цифры' },
      key: `it-feed-ctm-${env.fx.runId}`,
    });

    // Проверяем «Ленту» Боба: есть channel_post и открытая задача (readOnly, canJoin), НЕТ конфиденциальной.
    const feedRes = await env.fx.api(
      env.bob,
      'GET',
      `/chat/projects/${openProjectId}/feed?limit=20`,
    );
    expect(feedRes.status).toBe(200);
    const feed = paginatedSchema(projectFeedCardSchema).parse(await feedRes.json());
    expect(feed.items.some((c) => c.conversationId === confidentialTaskConvId)).toBe(false);

    const postCard = feed.items.find(
      (c) => c.kind === 'channel_post' && c.rootMessageId === rootId,
    );
    expect(postCard?.previewMessages.map((m) => m.text)).toEqual([
      'Объявление по объекту',
      'Ответ 2',
    ]);
    expect(postCard?.hiddenCount).toBe(1);

    const taskCard = feed.items.find((c) => c.conversationId === openTaskConvId);
    expect(taskCard).toBeDefined();
    expect(taskCard?.isMember).toBe(false);
    expect(taskCard?.canJoin).toBe(true);
    expect(taskCard?.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });

    // Боб читает открытую задачу readOnly, но конфиденциальную — 404 (даже с TASK_VIEW_ALL).
    const roConv = conversationListItemSchema.parse(
      await (await env.fx.api(env.bob, 'GET', `/chat/conversations/${openTaskConvId}`)).json(),
    );
    expect(roConv.readOnly).toBe(true);
    expect(roConv.canJoin).toBe(true);
    expect(
      (await env.fx.api(env.bob, 'GET', `/chat/conversations/${openTaskConvId}/messages`)).status,
    ).toBe(200);
    expect(
      (await env.fx.api(env.bob, 'GET', `/chat/conversations/${confidentialTaskConvId}`)).status,
    ).toBe(404);
    expect(
      (
        await env.fx.api(env.bob, 'POST', `/chat/conversations/${confidentialTaskConvId}/join`, {
          key: `it-jc-${env.fx.runId}`,
        })
      ).status,
    ).toBe(404);

    // `POST /join` подключает Боба наблюдателем и разрешает отправку сообщения.
    const joinRes = await env.fx.api(
      env.bob,
      'POST',
      `/chat/conversations/${openTaskConvId}/join`,
      {
        key: `it-join-${env.fx.runId}`,
      },
    );
    expect(joinRes.status).toBe(200);
    const joined = conversationListItemSchema.parse(await joinRes.json());
    expect(joined.readOnly).toBeFalsy();
    const sendAfterJoin = await env.fx.api(
      env.bob,
      'POST',
      `/chat/conversations/${openTaskConvId}/messages`,
      {
        body: { text: 'Присоединился к задаче' },
        key: `it-after-join-${env.fx.runId}`,
      },
    );
    expect(sendAfterJoin.status).toBe(201);

    // Событие `chat.project_activity` не создаётся для конфиденциальной беседы.
    const confActivity = await env.fx.prisma.event.count({
      where: {
        type: 'chat.project_activity',
        payload: { path: ['conversationId'], equals: confidentialTaskConvId },
      },
    });
    expect(confActivity).toBe(0);
  });

  it('секретный проект: не-участник получает 404 везде и не видит в списке проектов', async () => {
    expect(
      (await env.fx.api(env.bob, 'GET', `/chat/projects/${secretProjectId}/feed`)).status,
    ).toBe(404);
    expect(
      (await env.fx.api(env.bob, 'GET', `/chat/projects/${secretProjectId}/nodes-summary`)).status,
    ).toBe(404);
    expect(
      (
        await env.fx.api(env.bob, 'PATCH', `/chat/projects/${secretProjectId}`, {
          body: { pinned: true },
          key: `it-sp-${env.fx.runId}`,
        })
      ).status,
    ).toBe(404);
    const bobList = paginatedSchema(projectMessengerItemSchema).parse(
      await (await env.fx.api(env.bob, 'GET', '/chat/projects?limit=50')).json(),
    );
    expect(bobList.items.some((p) => p.id === secretProjectId)).toBe(false);
  });

  it('ленивый чат папки: null до 1-го сообщения, гонка 2 POST, /follow, 409 при удалении и 204 после obliterate', async () => {
    // 1. До первого сообщения `conversation: null` и 0 строк в БД.
    const empty = projectNodeConversationResultSchema.parse(
      await (
        await env.fx.api(
          env.alice,
          'GET',
          `/chat/conversations/by-project/${openProjectId}/nodes/${folderAId}`,
        )
      ).json(),
    );
    expect(empty.conversation).toBeNull();
    expect(empty.node.id).toBe(folderAId);
    expect(await env.fx.prisma.conversation.count({ where: { nodeId: folderAId } })).toBe(0);

    // 2. Два одновременных 1-х сообщения в папку B → ровно 1 беседа, оба сообщения сохранены.
    const [r1, r2] = await Promise.all([
      env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/by-project/${openProjectId}/nodes/${folderBId}/messages`,
        {
          body: { text: 'Первое от Алисы' },
          key: `it-race-1-${env.fx.runId}`,
        },
      ),
      env.fx.api(
        env.bob,
        'POST',
        `/chat/conversations/by-project/${openProjectId}/nodes/${folderBId}/messages`,
        {
          body: { text: 'Первое от Боба' },
          key: `it-race-2-${env.fx.runId}`,
        },
      ),
    ]);
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const p1 = sendProjectNodeMessageResultSchema.parse(await r1.json());
    const p2 = sendProjectNodeMessageResultSchema.parse(await r2.json());
    expect(p1.conversation.id).toBe(p2.conversation.id);
    expect(await env.fx.prisma.conversation.count({ where: { nodeId: folderBId } })).toBe(1);

    // 3. Папка A: 1 сообщение Алисы → у Алисы following=true, у Боба following=false; POST /follow меняет.
    const firstA = sendProjectNodeMessageResultSchema.parse(
      await (
        await env.fx.api(
          env.alice,
          'POST',
          `/chat/conversations/by-project/${openProjectId}/nodes/${folderAId}/messages`,
          {
            body: { text: 'Чертежи АР' },
            key: `it-fa-1-${env.fx.runId}`,
          },
        )
      ).json(),
    );
    expect(firstA.conversation.following).toBe(true);
    const bobNodeA = projectNodeConversationResultSchema.parse(
      await (
        await env.fx.api(
          env.bob,
          'GET',
          `/chat/conversations/by-project/${openProjectId}/nodes/${folderAId}`,
        )
      ).json(),
    );
    expect(bobNodeA.conversation?.following).toBe(false);
    const followOn = followConversationResultSchema.parse(
      await (
        await env.fx.api(env.bob, 'POST', `/chat/conversations/${firstA.conversation.id}/follow`, {
          body: { following: true },
          key: `it-fol-${env.fx.runId}`,
        })
      ).json(),
    );
    expect(followOn.following).toBe(true);

    // Сводка папок видит обе живые папки.
    const summary = projectNodesSummarySchema.parse(
      await (
        await env.fx.api(env.bob, 'GET', `/chat/projects/${openProjectId}/nodes-summary`)
      ).json(),
    );
    expect(summary.items.map((i) => i.nodeId).sort()).toEqual([folderAId, folderBId].sort());

    // 4. Удаление папки A с живым сообщением → 409 PROJECT_NODE_NOT_EMPTY.
    const delBusy = await env.fx.api(
      env.alice,
      'DELETE',
      `/projects/${openProjectId}/nodes/${folderAId}`,
      {
        key: `it-del-busy-${env.fx.runId}`,
      },
    );
    expect(delBusy.status).toBe(409);
    expect((await delBusy.json()).code).toBe(ErrorCode.PROJECT_NODE_NOT_EMPTY);

    // 5. После бесследного удаления единственного сообщения → папка удаляется (204).
    const delMsg = await env.fx.api(
      env.alice,
      'DELETE',
      `/chat/conversations/${firstA.conversation.id}/messages/${firstA.message.id}`,
      { key: `it-del-msg-${env.fx.runId}` },
    );
    expect(delMsg.status).toBe(204);
    const delFree = await env.fx.api(
      env.alice,
      'DELETE',
      `/projects/${openProjectId}/nodes/${folderAId}`,
      {
        key: `it-del-free-${env.fx.runId}`,
      },
    );
    expect(delFree.status).toBe(204);
  });
});
