import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  conversationListItemSchema,
  paginatedSchema,
  projectFeedCardSchema,
  projectMessengerItemSchema,
  taskListItemSchema,
} from '@nodus/contracts';

import {
  cleanupProjectSpaceEnv,
  createSpaceProject,
  setupProjectSpaceEnv,
  type SpaceFixtureEnv,
} from './project-messenger-space.fixture.js';

/**
 * Интеграционная проверка пространства проекта в мессенджере (#456):
 * `project_chat`, общая «Лента» (`ASC`, ≤ 2 превью), `readOnly` → `POST /join`,
 * изоляция конфиденциальных задач (даже при `TASK_VIEW_ALL`), секретных проектов
 * и валидация курсора ленты. Ленивые чаты папок — в `project-node-chat.integration.test.ts`.
 */
describe.skipIf(!process.env.DATABASE_URL)('project messenger space (integration, #456)', () => {
  let env: SpaceFixtureEnv;
  let openProjectId = '';
  let secretProjectId = '';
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
    // Статусы обоих ответов проверяем: молчаливый отказ второго POST раньше доходил до
    // превью как «Ответ 1 вместо Ответ 2» (флак #1443) — теперь падение указывает на причину.
    const reply1 = await env.fx.api(
      env.bob,
      'POST',
      `/chat/conversations/${projectChannelId}/messages`,
      {
        body: { text: 'Ответ 1', threadRootId: rootId },
        key: `it-feed-r1-${env.fx.runId}`,
      },
    );
    expect(reply1.status).toBe(201);
    const reply2 = await env.fx.api(
      env.carol,
      'POST',
      `/chat/conversations/${projectChannelId}/messages`,
      {
        body: { text: 'Ответ 2', threadRootId: rootId },
        key: `it-feed-r2-${env.fx.runId}`,
      },
    );
    expect(reply2.status).toBe(201);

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

    // Поддельный курсор ленты с невалидной датой отдаёт 400 (а не 500 от Postgres).
    const badCursor = Buffer.from(
      JSON.stringify({ at: 'not-a-date', id: '00000000-0000-4000-8000-000000000001' }),
    ).toString('base64url');
    expect(
      (
        await env.fx.api(
          env.alice,
          'GET',
          `/chat/projects/${openProjectId}/feed?cursor=${badCursor}`,
        )
      ).status,
    ).toBe(400);
  });
});
