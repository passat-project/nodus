import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  apiErrorResponseSchema,
  chatUnreadSummarySchema,
  conversationListItemSchema,
  paginatedSchema,
  projectMessengerItemSchema,
} from '@nodus/contracts';

import {
  cleanupProjectSpaceEnv,
  createSpaceProject,
  setupProjectSpaceEnv,
  type SpaceFixtureEnv,
} from './project-messenger-space.fixture.js';

/**
 * Интеграционная проверка фильтра «• Новые» (`unreadOnly=true`) (#1589):
 * - `GET /chat/conversations?scope=chats&unreadOnly=true` возвращает беседы во всех 4 приоритетах
 *   (`urgent`, `important`, `normal`, `quiet`), исключает прочитанные и показывает `snoozed`
 *   с новым непрочитанным сообщением (#1960);
 * - `GET /chat/projects?unreadOnly=true` отбирает только проекты с непрочитанными сообщениями.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'chat unreadOnly=true filter across 4 priority buckets (integration, #1589)',
  () => {
    let env: SpaceFixtureEnv;
    const createdGroupIds: string[] = [];

    beforeAll(async () => {
      env = await setupProjectSpaceEnv();
    }, 120_000);

    afterAll(async () => {
      if (!env) return;
      await env.fx.quiesce();
      if (createdGroupIds.length > 0) {
        await env.fx.prisma.$executeRaw`
          UPDATE messages SET reply_to_id = NULL, thread_root_id = NULL
          WHERE conversation_id = ANY(${createdGroupIds}::uuid[])
        `;
        await env.fx.prisma.conversation.deleteMany({ where: { id: { in: createdGroupIds } } });
      }
      await env.fx.prisma.conversationMember.deleteMany({
        where: { userId: { in: Object.values(env.fx.users).map((u) => u.id) } },
      });
      await cleanupProjectSpaceEnv(env);
    });

    it('возвращает все 4 приоритета непрочитанных, скрывает прочитанные и показывает snoozed с новым непрочитанным', async () => {
      const createGroup = async (keySlug: string, title: string) => {
        const res = await env.fx.api(env.alice, 'POST', '/chat/conversations', {
          body: { type: 'group', title, memberIds: [env.bob.id] },
          key: `it-uo-grp-${keySlug}-${env.fx.runId}`,
        });
        expect(res.status).toBe(201);
        const conv = conversationListItemSchema.parse(await res.json());
        createdGroupIds.push(conv.id);
        return conv.id;
      };

      const quietMutedGroupId = await createGroup('quiet', `ТихийMute-${env.fx.runId}`);
      const normalGroupId = await createGroup('normal', `Обычный-${env.fx.runId}`);
      const urgentMutedGroupId = await createGroup('urgent', `СрочныйMute-${env.fx.runId}`);
      const snoozedGroupId = await createGroup('snoozed', `Отложенный-${env.fx.runId}`);
      const readGroupId = await createGroup('read', `Прочитанный-${env.fx.runId}`);

      const directRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/direct/${env.bob.id}`,
        { key: `it-uo-dm-${env.fx.runId}` },
      );
      expect(directRes.status).toBe(201);
      const directId = conversationListItemSchema.parse(await directRes.json()).id;
      createdGroupIds.push(directId);

      // quiet = 1 (обычное сообщение в замьюченной группе)
      await env.fx.api(env.bob, 'PATCH', `/chat/conversations/${quietMutedGroupId}`, {
        body: { muted: true },
        key: `it-uo-qm-${env.fx.runId}`,
      });
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${quietMutedGroupId}/messages`, {
        body: { text: 'Тихое непрочитанное' },
        key: `it-uo-m0-${env.fx.runId}`,
      });
      // normal = 1
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${normalGroupId}/messages`, {
        body: { text: 'Обычное непрочитанное' },
        key: `it-uo-m1-${env.fx.runId}`,
      });
      // important = 1 (личка)
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${directId}/messages`, {
        body: { text: 'Важное в личке' },
        key: `it-uo-m2-${env.fx.runId}`,
      });
      // urgent = 1 (молния в замьюченном чате)
      await env.fx.api(env.bob, 'PATCH', `/chat/conversations/${urgentMutedGroupId}`, {
        body: { muted: true },
        key: `it-uo-mute-${env.fx.runId}`,
      });
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${urgentMutedGroupId}/messages`, {
        body: { text: 'Срочное с молнией', urgent: true },
        key: `it-uo-m3-${env.fx.runId}`,
      });
      // №1960: snoozed на непрочитанной запрещён (409), на прочитанной разрешён,
      // а новое сообщение в отмеченной беседе снова делает её непрочитанной.
      const snoozedMsgRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${snoozedGroupId}/messages`,
        { body: { text: 'Отложено' }, key: `it-uo-m4-${env.fx.runId}` },
      );
      const snoozedSeq = ((await snoozedMsgRes.json()) as { seq: number }).seq;
      const snoozeUnread = await env.fx.api(
        env.bob,
        'PATCH',
        `/chat/conversations/${snoozedGroupId}`,
        { body: { snoozed: true }, key: `it-uo-snz-reject-${env.fx.runId}` },
      );
      expect(snoozeUnread.status).toBe(409);
      expect(apiErrorResponseSchema.parse(await snoozeUnread.json()).code).toBe(
        ErrorCode.CHAT_SNOOZE_UNREAD,
      );
      await env.fx.api(env.bob, 'POST', `/chat/conversations/${snoozedGroupId}/read`, {
        body: { upToSeq: snoozedSeq },
        key: `it-uo-snz-read-${env.fx.runId}`,
      });
      const snoozeRead = await env.fx.api(
        env.bob,
        'PATCH',
        `/chat/conversations/${snoozedGroupId}`,
        { body: { snoozed: true }, key: `it-uo-snz-${env.fx.runId}` },
      );
      expect(snoozeRead.status).toBe(200);
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${snoozedGroupId}/messages`, {
        body: { text: 'Отложено — новое' },
        key: `it-uo-m4b-${env.fx.runId}`,
      });
      // прочитанный → НЕ должен попадать в unreadOnly=true
      const readMsgRes = await env.fx.api(
        env.alice,
        'POST',
        `/chat/conversations/${readGroupId}/messages`,
        { body: { text: 'Уже прочитано' }, key: `it-uo-m5-${env.fx.runId}` },
      );
      const readSeq = ((await readMsgRes.json()) as { seq: number }).seq;
      await env.fx.api(env.bob, 'POST', `/chat/conversations/${readGroupId}/read`, {
        body: { upToSeq: readSeq },
        key: `it-uo-rd-${env.fx.runId}`,
      });

      const unreadList = paginatedSchema(conversationListItemSchema).parse(
        await (
          await env.fx.api(
            env.bob,
            'GET',
            '/chat/conversations?scope=chats&unreadOnly=true&limit=50',
          )
        ).json(),
      );
      const ids = new Set(unreadList.items.map((c) => c.id));
      expect(ids.has(quietMutedGroupId)).toBe(true); // quiet
      expect(ids.has(normalGroupId)).toBe(true); // normal
      expect(ids.has(directId)).toBe(true); // important
      expect(ids.has(urgentMutedGroupId)).toBe(true); // urgent
      expect(ids.has(snoozedGroupId)).toBe(true);
      expect(unreadList.items.find((c) => c.id === snoozedGroupId)?.snoozed).toBe(true);
      expect(ids.has(readGroupId)).toBe(false);

      const summary = chatUnreadSummarySchema.parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/conversations/unread-summary')).json(),
      );
      expect(summary.chats.urgent).toBeGreaterThanOrEqual(1);
      expect(summary.chats.important).toBeGreaterThanOrEqual(1);
      expect(summary.chats.normal).toBeGreaterThanOrEqual(1);
      expect(summary.chats.quiet).toBeGreaterThanOrEqual(1);

      // Проверяем также вкладку «Проекты» с `unreadOnly=true`:
      const projUnread = await createSpaceProject(env, {
        name: `Новые-проект ${env.fx.runId}`,
        memberIds: [env.bob.id],
      });
      const projRead = await createSpaceProject(env, {
        name: `Чистый-проект ${env.fx.runId}`,
        memberIds: [env.bob.id],
      });
      const projUnreadChatId = conversationListItemSchema.parse(
        await (
          await env.fx.api(env.alice, 'GET', `/chat/conversations/by-project/${projUnread.id}/chat`)
        ).json(),
      ).id;
      await env.fx.api(env.alice, 'POST', `/chat/conversations/${projUnreadChatId}/messages`, {
        body: { text: 'Сообщение в проекте' },
        key: `it-uo-pm-${env.fx.runId}`,
      });

      const projectsFiltered = paginatedSchema(projectMessengerItemSchema).parse(
        await (await env.fx.api(env.bob, 'GET', '/chat/projects?unreadOnly=true&limit=50')).json(),
      );
      expect(projectsFiltered.items.some((p) => p.id === projUnread.id)).toBe(true);
      expect(projectsFiltered.items.some((p) => p.id === projRead.id)).toBe(false);
    });
  },
);
