import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  followConversationResultSchema,
  projectNodeConversationResultSchema,
  projectNodesSummarySchema,
  sendProjectNodeMessageResultSchema,
} from '@nodus/contracts';

import {
  cleanupProjectSpaceEnv,
  createSpaceNode,
  createSpaceProject,
  setupProjectSpaceEnv,
  type SpaceFixtureEnv,
} from './project-messenger-space.fixture.js';

/**
 * Интеграционная проверка ленивых чатов папок проекта (`project_node`, #456):
 * `conversation: null` до первого сообщения, гонка двух одновременных POST,
 * подписка `POST /follow`, сводка `nodes-summary`, запрет удаления непустой
 * папки (`409 PROJECT_NODE_NOT_EMPTY`) и освобождение после obliterate.
 */
describe.skipIf(!process.env.DATABASE_URL)('project node lazy chat (integration, #456)', () => {
  let env: SpaceFixtureEnv;
  let openProjectId = '';
  let folderAId = '';
  let folderBId = '';

  beforeAll(async () => {
    env = await setupProjectSpaceEnv();
    const openProj = await createSpaceProject(env, {
      name: `Объект Папки ${env.fx.runId}`,
      memberIds: [env.bob.id, env.carol.id],
    });
    openProjectId = openProj.id;
    folderAId = await createSpaceNode(env, openProjectId, 'АР Раздел');
    folderBId = await createSpaceNode(env, openProjectId, 'КР Раздел');
  }, 120_000);

  afterAll(async () => {
    await cleanupProjectSpaceEnv(env);
  });

  it('null до 1-го сообщения, гонка 2 POST, /follow, 409 при удалении и 204 после obliterate', async () => {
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
    expect(((await delBusy.json()) as { code?: string }).code).toBe(
      ErrorCode.PROJECT_NODE_NOT_EMPTY,
    );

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
