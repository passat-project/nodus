import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Permission,
  letterCountersSchema,
  paginatedSchema,
  projectCountersSchema,
  projectDetailSchema,
  projectListItemSchema,
  taskCountersSchema,
  taskDetailSchema,
  taskListItemSchema,
} from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Интеграционный тест единых счётчиков портала, просмотров и фикса прав руководителя
 * проекта на карточке задачи (#1416) на живых HTTP/PG/Redis.
 */
describe.skipIf(!process.env.DATABASE_URL)('единые счётчики и просмотры (#1416)', () => {
  let fx: ChatTestFixture<'alice' | 'bob' | 'carol' | 'dave'>;
  let alice: ChatUser;
  let bob: ChatUser;
  let carol: ChatUser;
  let dave: ChatUser;
  let projectTypeId: string;

  beforeAll(async () => {
    fx = await setupChatFixture(['alice', 'bob', 'carol', 'dave']);
    for (const flag of ['projects', 'tasks', 'chat', 'correspondence', 'notifications']) {
      await fx.prisma.featureFlag.upsert({
        where: { key: flag },
        update: { enabled: true },
        create: { key: flag, enabled: true },
      });
    }
    const tokens = fx.app.get(TokenService);
    const mint = async (u: ChatUser, permissions: Permission[]): Promise<ChatUser> => ({
      ...u,
      token: await tokens.signAccessToken(
        { id: u.id, email: u.email, displayName: u.displayName, permissions },
        'integration-test-session',
      ),
    });
    const base = [Permission.PROJECT_CREATE, Permission.TASK_CREATE];
    alice = await mint(fx.users.alice, base);
    bob = await mint(fx.users.bob, base);
    carol = await mint(fx.users.carol, base);
    dave = await mint(fx.users.dave, [Permission.TASK_CREATE]);

    const typesRes = await fx.api(alice, 'GET', '/projects/types');
    expect(typesRes.status).toBe(200);
    const body = (await typesRes.json()) as { items?: { id: string }[] } | { id: string }[];
    const types = Array.isArray(body) ? body : (body.items ?? []);
    projectTypeId = types[0]!.id;
  }, 120_000);

  afterAll(async () => {
    if (!fx) return;
    await fx.quiesce();
    const userIds = Object.values(fx.users).map((u) => u.id);
    const projectIds = (
      await fx.prisma.project.findMany({
        where: { creatorId: { in: userIds } },
        select: { id: true },
      })
    ).map((p) => p.id);
    if (projectIds.length > 0) {
      await fx.prisma.task.updateMany({
        where: { projectId: { in: projectIds } },
        data: { projectId: null },
      });
      await fx.prisma.conversation.deleteMany({
        where: { projectId: { in: projectIds }, type: 'project_channel' },
      });
      await fx.prisma.project.deleteMany({ where: { id: { in: projectIds } } });
      await fx.prisma.event.deleteMany({
        where: { aggregateType: 'project', aggregateId: { in: projectIds } },
      });
    }
    await fx.prisma.task.deleteMany({ where: { creatorId: { in: userIds } } });
    await fx.cleanup();
  });

  it('задачи: просрочка у постановщика/исполнителя, точка наблюдателя гасится POST /tasks/:id/view и право руководителя проекта в detail', async () => {
    const pRes = await fx.api(alice, 'POST', '/projects', {
      body: {
        typeId: projectTypeId,
        name: 'Проект счётчиков #1416',
        code: `C1416-${fx.runId}`,
        managerId: dave.id,
      },
      key: `p1416-1-${fx.runId}`,
    });
    expect(pRes.status).toBe(201);
    const project = projectDetailSchema.parse(await pRes.json());

    const pastDeadline = new Date(Date.now() - 48 * 3600_000).toISOString();
    const tRes = await fx.api(alice, 'POST', '/tasks', {
      body: {
        title: 'Просроченная задача #1416',
        assigneeId: bob.id,
        observerIds: [carol.id],
        projectId: project.id,
        deadline: pastDeadline,
      },
      key: `t1416-1-${fx.runId}`,
    });
    expect(tRes.status).toBe(201);
    const task = taskListItemSchema.parse(await tRes.json());

    // Постановщик (alice) и исполнитель (bob) видят красный счётчик по просроченной задаче.
    const aliceCounters = taskCountersSchema.parse(
      await (await fx.api(alice, 'GET', '/tasks/counters')).json(),
    );
    expect(aliceCounters.buckets.important).toBeGreaterThanOrEqual(1);
    expect(aliceCounters.byRole.creator.important).toBeGreaterThanOrEqual(1);

    const bobCounters = taskCountersSchema.parse(
      await (await fx.api(bob, 'GET', '/tasks/counters')).json(),
    );
    expect(bobCounters.buckets.important).toBeGreaterThanOrEqual(1);
    expect(bobCounters.byRole.assignee.important).toBeGreaterThanOrEqual(1);

    // Наблюдатель (carol) видит только тихую точку, без цифр.
    const carolBefore = taskCountersSchema.parse(
      await (await fx.api(carol, 'GET', '/tasks/counters')).json(),
    );
    expect(carolBefore.buckets.important).toBe(0);
    expect(carolBefore.buckets.normal).toBe(0);
    expect(carolBefore.buckets.quiet).toBeGreaterThanOrEqual(1);
    expect(carolBefore.byRole.observer.quiet).toBeGreaterThanOrEqual(1);

    // После POST /tasks/:id/view точка наблюдателя гаснет.
    const viewRes = await fx.api(carol, 'POST', `/tasks/${task.id}/view`);
    expect(viewRes.status).toBe(204);
    const carolAfter = taskCountersSchema.parse(
      await (await fx.api(carol, 'GET', '/tasks/counters')).json(),
    );
    expect(carolAfter.buckets.quiet).toBe(0);

    // Фикс #1416: руководитель проекта (dave) получает canEdit=true в detail задачи проекта.
    const daveDetailRes = await fx.api(dave, 'GET', `/tasks/${task.id}`);
    expect(daveDetailRes.status).toBe(200);
    const daveDetail = taskDetailSchema.parse(await daveDetailRes.json());
    expect(daveDetail.access.canEdit).toBe(true);
  });

  it('проекты и письма: GET /projects/counters, actionRequired=true, POST /projects/:id/view (с 404 на секретный) и GET /letters/counters', async () => {
    const pRes = await fx.api(alice, 'POST', '/projects', {
      body: {
        typeId: projectTypeId,
        name: 'Секретный проект #1416',
        code: `S1416-${fx.runId}`,
        visibility: 'secret',
        managerId: alice.id,
      },
      key: `p1416-2-${fx.runId}`,
    });
    expect(pRes.status).toBe(201);
    const project = projectDetailSchema.parse(await pRes.json());

    const pCountersRes = await fx.api(alice, 'GET', '/projects/counters');
    expect(pCountersRes.status).toBe(200);
    const pCounters = projectCountersSchema.parse(await pCountersRes.json());
    expect(pCounters.actionRequired).toBeGreaterThanOrEqual(0);

    const pListRes = await fx.api(alice, 'GET', '/projects?actionRequired=true');
    expect(pListRes.status).toBe(200);
    paginatedSchema(projectListItemSchema).parse(await pListRes.json());

    // Просмотр своего проекта — 204, чужого секретного — 404 без утечки.
    expect((await fx.api(alice, 'POST', `/projects/${project.id}/view`)).status).toBe(204);
    expect((await fx.api(bob, 'POST', `/projects/${project.id}/view`)).status).toBe(404);

    // Корреспонденция: GET /letters/counters возвращает 4-уровневые бакеты вкладок.
    const lCountersRes = await fx.api(alice, 'GET', '/letters/counters');
    expect(lCountersRes.status).toBe(200);
    const lCounters = letterCountersSchema.parse(await lCountersRes.json());
    expect(lCounters.incomingBuckets.important).toBeGreaterThanOrEqual(0);
    expect(lCounters.overdue).toBeGreaterThanOrEqual(0);
  });
});
