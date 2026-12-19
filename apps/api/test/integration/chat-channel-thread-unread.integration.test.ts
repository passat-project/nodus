import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversationListItemSchema, readConversationResultSchema } from '@nodus/contracts';

import {
  cleanupProjectSpaceEnv,
  createSpaceProject,
  setupProjectSpaceEnv,
  type SpaceFixtureEnv,
} from './project-messenger-space.fixture.js';

/**
 * Интеграционная проверка бакетов непрочитанных в тредах канала (#1677):
 * - обычный ответ в наблюдаемом треде → `normal` (серый), не `important`;
 * - прямой `reply` на своё сообщение → `important` (красный);
 * - прочтение треда сбрасывает оба бакета;
 * - отписка + повторное «Следить» ставит watermark на хвост и не поднимает старые ответы.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'chat channel thread unread buckets (integration, #1677)',
  () => {
    let env: SpaceFixtureEnv;
    let projectId = '';

    beforeAll(async () => {
      env = await setupProjectSpaceEnv();
      projectId = (
        await createSpaceProject(env, {
          name: `Тред канала ${env.fx.runId}`,
          memberIds: [env.bob.id],
        })
      ).id;
    }, 60_000);

    afterAll(async () => {
      await cleanupProjectSpaceEnv(env);
    });

    it('обычный ответ — normal, reply на своё сообщение — important, «Следить» не поднимает старые ответы', async () => {
      const channel = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.alice, 'GET', `/chat/conversations/by-project/${projectId}`)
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

      await env.fx.api(env.bob, 'POST', `/chat/conversations/${channel.id}/read`, {
        body: { upToSeq: post.seq },
        key: `it-ch-bob-feed-read-${env.fx.runId}`,
      });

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

      // Обычный ответ без replyToId и без @упоминания → normal=1, important=0.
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
          await env.fx.api(env.bob, 'GET', `/chat/conversations/by-project/${projectId}`)
        ).json(),
      );
      expect(channelAfterPlain.unread).toEqual({ urgent: 0, important: 0, normal: 1, quiet: 0 });
      // Прямая проверка `feedImportantSql` в «Ленте» проекта (#1677).
      const feedAfterPlain = (await (
        await env.fx.api(env.bob, 'GET', `/chat/projects/${projectId}/feed?limit=20`)
      ).json()) as {
        items: {
          id: string;
          kind: string;
          unread: { urgent: number; important: number; normal: number; quiet: number };
        }[];
      };
      const plainFeedCard = feedAfterPlain.items.find(
        (item) => item.kind === 'channel_post' && item.id === post.id,
      );
      expect(plainFeedCard?.unread).toEqual({ urgent: 0, important: 0, normal: 1, quiet: 0 });

      // Прямой reply на сообщение Боба → important=1, normal=1.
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
          await env.fx.api(env.bob, 'GET', `/chat/conversations/by-project/${projectId}`)
        ).json(),
      );
      expect(channelAfterReply.unread).toEqual({ urgent: 0, important: 1, normal: 1, quiet: 0 });

      // Чтение треда сбрасывает оба бакета.
      const readThread = readConversationResultSchema.parse(
        await (
          await env.fx.api(env.bob, 'POST', `/chat/conversations/${channel.id}/read`, {
            body: { upToSeq: directReply.seq, threadRootId: post.id },
            key: `it-ch-read-thread-${env.fx.runId}`,
          })
        ).json(),
      );
      expect(readThread.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });

      // Отписка и повторное «Следить» ставит watermark на хвост — старые ответы не вспыхивают.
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
          await env.fx.api(env.bob, 'GET', `/chat/conversations/by-project/${projectId}`)
        ).json(),
      );
      expect(channelAfterRewatch.unread).toEqual({ urgent: 0, important: 0, normal: 0, quiet: 0 });
    });
  },
);
