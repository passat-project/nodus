import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chatUnreadSummarySchema,
  conversationListItemSchema,
  paginatedSchema,
  projectMessengerItemSchema,
  readConversationResultSchema,
  taskListItemSchema,
} from '@nodus/contracts';

import { completeProjectViaTransitions } from './project-test-helpers.js';
import {
  cleanupProjectSpaceEnv,
  createSpaceProject,
  setupProjectSpaceEnv,
  type SpaceFixtureEnv,
} from './project-messenger-space.fixture.js';

/**
 * Интеграционная проверка 4-бакетных непрочитанных (`urgent/important/normal/quiet`),
 * разделения 4 вкладок (`chats/projects/tasks/letters`), дедуплицированного `total`,
 * автоскрытия завершённых проектов/задач и синхронизации `project_id` задачи (#456).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'chat unread buckets & auto-hide (integration, #456)',
  () => {
    let env: SpaceFixtureEnv;
    let proj1Id = '';
    let proj2Id = '';
    let manualChannelId = '';
    let projectChannelId = '';
    let projectChatId = '';
    let projectTaskId = '';
    let projectTaskConvId = '';

    beforeAll(async () => {
      env = await setupProjectSpaceEnv();
      proj1Id = (
        await createSpaceProject(env, {
          name: `Бакеты-1 ${env.fx.runId}`,
          memberIds: [env.bob.id],
        })
      ).id;
      proj2Id = (
        await createSpaceProject(env, {
          name: `Бакеты-2 ${env.fx.runId}`,
          memberIds: [env.bob.id],
        })
      ).id;

      // Ручной канал (не привязанный к проекту) — должен жить в `scope=chats`.
      const chRes = await env.fx.api(env.alice, 'POST', '/chat/conversations', {
        body: {
          type: 'project_channel',
          title: `Ручной канал ${env.fx.runId}`,
          memberIds: [env.bob.id],
        },
        key: `it-mch-${env.fx.runId}`,
      });
      expect(chRes.status).toBe(201);
      manualChannelId = conversationListItemSchema.parse(await chRes.json()).id;

      projectChannelId = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.alice, 'GET', `/chat/conversations/by-project/${proj1Id}`)
        ).json(),
      ).id;
      projectChatId = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.alice, 'GET', `/chat/conversations/by-project/${proj1Id}/chat`)
        ).json(),
      ).id;

      // Задача внутри proj1: при создании сразу получает `conversations.project_id = proj1Id`.
      const taskRes = await env.fx.api(env.alice, 'POST', '/tasks', {
        body: {
          title: `Задача бакетов ${env.fx.runId}`,
          projectId: proj1Id,
          assigneeId: env.bob.id,
        },
        key: `it-bt-${env.fx.runId}`,
      });
      expect(taskRes.status).toBe(201);
      projectTaskId = taskListItemSchema.parse(await taskRes.json()).id;
      projectTaskConvId = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.bob, 'GET', `/chat/conversations/by-task/${projectTaskId}`)
        ).json(),
      ).id;
    }, 120_000);

    afterAll(async () => {
      await cleanupProjectSpaceEnv(env);
    });

    it('4 вкладки: ручной канал в chats, проектный канал вне chats, задача с project_id', async () => {
      const chats = paginatedSchema(conversationListItemSchema).parse(
        await (
          await env.fx.api(env.bob, 'GET', '/chat/conversations?scope=chats&limit=100')
        ).json(),
      );
      expect(chats.items.some((c) => c.id === manualChannelId)).toBe(true);
      expect(chats.items.some((c) => c.id === projectChannelId)).toBe(false);
      expect(chats.items.some((c) => c.id === projectChatId)).toBe(false);

      const dbConv = await env.fx.prisma.conversation.findUnique({
        where: { id: projectTaskConvId },
        select: { projectId: true },
      });
      expect(dbConv?.projectId).toBe(proj1Id);
    });

    it('4 бакета (urgent/important/normal/quiet), пробой Mute молнией, дедуп total и POST /read', async () => {
      // 1. Обычное сообщение в project_chat → normal = 1; @упоминание → important = 1.
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${projectChatId}/messages`, {
        body: { text: 'Обычное сообщение' },
        key: `it-ub-1-${env.fx.runId}`,
      });
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${projectChatId}/messages`, {
        body: { text: `Привет @[Боб](user:${env.bob.id})` },
        key: `it-ub-2-${env.fx.runId}`,
      });

      // 2. Задача проекта (одновременно в `projects` и `tasks`, в `total` — 1 раз!):
      // Мьютим задачу у Боба, пишем обычное (→ quiet=1) и срочное с молнией (→ urgent=1, пробивает Mute!).
      await env.fx.api(env.bob, 'PATCH', `/chat/conversations/${projectTaskConvId}`, {
        body: { muted: true },
        key: `it-ub-mute-${env.fx.runId}`,
      });
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${projectTaskConvId}/messages`, {
        body: { text: 'Тихое сообщение в замьюченной задаче' },
        key: `it-ub-3-${env.fx.runId}`,
      });
      const urgentMsgRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${projectTaskConvId}/messages`,
        {
          body: { text: 'СРОЧНО по задаче', urgent: true },
          key: `it-ub-4-${env.fx.runId}`,
        },
      );
      expect(urgentMsgRes.status).toBe(201);
      const urgentSeq = ((await urgentMsgRes.json()) as { seq: number }).seq;

      const summary = chatUnreadSummarySchema.parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/conversations/unread-summary')).json(),
      );
      expect(summary.chats).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
      expect(summary.projects).toEqual({ urgent: 1, important: 1, normal: 1, quiet: 1 });
      // Дедуп `total`: chats + projects === total (0 дублей, #1510).
      expect(summary.total).toEqual({ urgent: 1, important: 1, normal: 1, quiet: 1 });

      // Чтение задачи сбрасывает её бакеты в 0.
      const readRes = readConversationResultSchema.parse(
        await (
          await env.fx.api(env.bob, 'POST', `/chat/conversations/${projectTaskConvId}/read`, {
            body: { upToSeq: urgentSeq },
            key: `it-ub-read-${env.fx.runId}`,
          })
        ).json(),
      );
      expect(readRes.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
      expect(readRes.unreadCount).toBe(0);
    });

    it('автоскрытие завершённого проекта при 0 непрочитанных, всплытие при дописке и includeClosed/search', async () => {
      // Завершаем proj2 (0 непрочитанных) по маршруту стадий.
      await completeProjectViaTransitions(env.fx, env.alice, proj2Id);
      const proj2ChatId = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.alice, 'GET', `/chat/conversations/by-project/${proj2Id}/chat`)
        ).json(),
      ).id;

      // По умолчанию закрытый проект с 0 непрочитанных скрыт.
      const hiddenList = paginatedSchema(projectMessengerItemSchema).parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/projects?limit=50')).json(),
      );
      expect(hiddenList.items.some((p) => p.id === proj2Id)).toBe(false);

      // `includeClosed=true` и `search` показывают завершённый проект.
      const withClosed = paginatedSchema(projectMessengerItemSchema).parse(
        await (
          await env.fx.api(env.bob, 'GET', '/chat/projects?includeClosed=true&limit=50')
        ).json(),
      );
      expect(withClosed.items.some((p) => p.id === proj2Id && p.closed)).toBe(true);
      const bySearch = paginatedSchema(projectMessengerItemSchema).parse(
        await (
          await env.fx.api(
            env.bob,
            'GET',
            `/chat/projects?search=${encodeURIComponent(`Бакеты-2 ${env.fx.runId}`)}`,
          )
        ).json(),
      );
      expect(bySearch.items.some((p) => p.id === proj2Id)).toBe(true);

      // Дописка в закрытый проект поднимает его обратно в активный список.
      const msgRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${proj2ChatId}/messages`,
        {
          body: { text: 'Уточнение после сдачи' },
          key: `it-closed-msg-${env.fx.runId}`,
        },
      );
      const msgSeq = ((await msgRes.json()) as { seq: number }).seq;
      const resurfaced = paginatedSchema(projectMessengerItemSchema).parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/projects?limit=50')).json(),
      );
      expect(resurfaced.items.some((p) => p.id === proj2Id)).toBe(true);

      // После прочтения снова скрывается.
      await env.fx.api(env.bob, 'POST', `/chat/conversations/${proj2ChatId}/read`, {
        body: { upToSeq: msgSeq },
        key: `it-closed-read-${env.fx.runId}`,
      });
      const hiddenAgain = paginatedSchema(projectMessengerItemSchema).parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/projects?limit=50')).json(),
      );
      expect(hiddenAgain.items.some((p) => p.id === proj2Id)).toBe(false);
    });

    it('перенос задачи в другой проект обновляет `conversations.project_id`', async () => {
      const moveRes = await env.fx.api(env.alice, 'PATCH', `/tasks/${projectTaskId}`, {
        body: { projectId: proj2Id },
        key: `it-move-t-${env.fx.runId}`,
      });
      expect(moveRes.status).toBe(200);
      // Ждём асинхронный обработчик `task.updated` до 10 с.
      let updatedProjectId: string | null = null;
      for (let i = 0; i < 50; i += 1) {
        const row = await env.fx.prisma.conversation.findUnique({
          where: { id: projectTaskConvId },
          select: { projectId: true },
        });
        updatedProjectId = row?.projectId ?? null;
        if (updatedProjectId === proj2Id) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      expect(updatedProjectId).toBe(proj2Id);
    }, 20_000);

    it('тред канала (#1677): обычный ответ — normal, reply на своё сообщение — important, «Следить» не поднимает старые ответы', async () => {
      const channel = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.alice, 'GET', `/chat/conversations/by-project/${proj1Id}`)
        ).json(),
      );
      const postRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${channel.id}/messages`,
        {
          body: { text: 'Корневой пост для проверки бакетов треда' },
          key: `it-ch-root-${env.fx.runId}`,
        },
      );
      expect(postRes.status).toBe(201);
      const post = (await postRes.json()) as { id: string; seq: number };

      // Боб читает ленту канала до поста.
      await env.fx.api(env.bob, 'POST', `/chat/conversations/${channel.id}/read`, {
        body: { upToSeq: post.seq },
        key: `it-ch-bob-feed-read-${env.fx.runId}`,
      });

      // Боб отвечает в тред (становится наблюдателем).
      const bobReplyRes = await env.fx.api(
        env.bob,
        'POST',
        `/chat/conversations/${channel.id}/messages`,
        {
          body: { text: 'Мой ответ в треде', threadRootId: post.id },
          key: `it-ch-bob-reply-${env.fx.runId}`,
        },
      );
      expect(bobReplyRes.status).toBe(201);
      const bobReply = (await bobReplyRes.json()) as { id: string; seq: number };

      // Алиса пишет обычный ответ в тред (без replyToId и без @упоминания) → у Боба normal=1, important=0.
      const plainReplyRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${channel.id}/messages`,
        {
          body: { text: 'Обычный ответ в треде', threadRootId: post.id },
          key: `it-ch-plain-${env.fx.runId}`,
        },
      );
      expect(plainReplyRes.status).toBe(201);
      const channelAfterPlain = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.bob, 'GET', `/chat/conversations/by-project/${proj1Id}`)
        ).json(),
      );
      expect(channelAfterPlain.unread).toEqual({ urgent: 0, important: 0, normal: 1, quiet: 0 });

      // Алиса отвечает прямым reply на сообщение Боба → у Боба important=1, normal=1.
      const directReplyRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${channel.id}/messages`,
        {
          body: {
            text: 'Ответ именно на твоё сообщение',
            threadRootId: post.id,
            replyToId: bobReply.id,
          },
          key: `it-ch-direct-reply-${env.fx.runId}`,
        },
      );
      expect(directReplyRes.status).toBe(201);
      const directReply = (await directReplyRes.json()) as { seq: number };
      const channelAfterReply = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.bob, 'GET', `/chat/conversations/by-project/${proj1Id}`)
        ).json(),
      );
      expect(channelAfterReply.unread).toEqual({ urgent: 0, important: 1, normal: 1, quiet: 0 });

      // Боб читает тред → оба бакета сбрасываются в 0.
      const readThread = readConversationResultSchema.parse(
        await (
          await env.fx.api(env.bob, 'POST', `/chat/conversations/${channel.id}/read`, {
            body: { upToSeq: directReply.seq, threadRootId: post.id },
            key: `it-ch-read-thread-${env.fx.runId}`,
          })
        ).json(),
      );
      expect(readThread.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });

      // Боб отписывается и снова нажимает «Следить» — старые ответы не вспыхивают непрочитанными.
      await env.fx.api(
        env.bob,
        'POST',
        `/chat/conversations/${channel.id}/threads/${post.id}/watch`,
        { key: `it-ch-unwatch-${env.fx.runId}` },
      );
      await env.fx.api(
        env.bob,
        'POST',
        `/chat/conversations/${channel.id}/threads/${post.id}/watch`,
        { key: `it-ch-rewatch-${env.fx.runId}` },
      );
      const channelAfterRewatch = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.bob, 'GET', `/chat/conversations/by-project/${proj1Id}`)
        ).json(),
      );
      expect(channelAfterRewatch.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
    });
  },
);
