import { expect } from 'vitest';
import {
  Permission,
  PROJECT_EVENTS,
  type ProjectDetail,
  projectDetailSchema,
} from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { dispatchOwnEvent, eventIdOf } from './outbox-test-utils.js';

export type SpaceUsers = 'alice' | 'bob' | 'carol' | 'dave';

export interface SpaceFixtureEnv {
  fx: ChatTestFixture<SpaceUsers>;
  alice: ChatUser;
  bob: ChatUser;
  carol: ChatUser;
  dave: ChatUser;
  typeId: string;
  needsCode: boolean;
  kindId: string;
}

/** Разворачивает интеграционную фикстуру для тестов пространства проекта и бакетов (#456). */
export async function setupProjectSpaceEnv(): Promise<SpaceFixtureEnv> {
  const fx = await setupChatFixture<SpaceUsers>(['alice', 'bob', 'carol', 'dave']);
  for (const flag of ['projects', 'tasks', 'chat', 'correspondence']) {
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
  const alice = await mint(fx.users.alice, [
    Permission.PROJECT_CREATE,
    Permission.PROJECT_MANAGE,
    Permission.PROJECT_CHANNEL_POST,
    Permission.TASK_CREATE,
  ]);
  const bob = await mint(fx.users.bob, [Permission.TASK_CREATE, Permission.TASK_VIEW_ALL]);
  const carol = await mint(fx.users.carol, [Permission.TASK_CREATE]);
  const dave = await mint(fx.users.dave, [Permission.TASK_CREATE]);

  const typesRes = await fx.api(alice, 'GET', '/projects/types');
  const types = (await typesRes.json()) as Array<{
    id: string;
    folderTree?: Array<{ id: string; parentId: string | null; kindId: string }> | null;
  }>;
  const kindsRes = await fx.api(alice, 'GET', '/projects/node-kinds');
  const kinds = (await kindsRes.json()) as Array<{ id: string }>;
  expect(types.length).toBeGreaterThan(0);
  expect(kinds.length).toBeGreaterThan(0);
  const freeType = types.find((t) => !t.folderTree || t.folderTree.length === 0) ?? types[0]!;
  const rootTreeNode = freeType.folderTree?.find((n) => n.parentId === null);
  const kindId = rootTreeNode?.kindId ?? kinds[0]!.id;
  const needsCode = Boolean(freeType.folderTree && freeType.folderTree.length > 0);

  return { fx, alice, bob, carol, dave, typeId: freeType.id, needsCode, kindId };
}

/** Создаёт проект и добавляет переданных участников в его ручной состав. */
export async function createSpaceProject(
  env: SpaceFixtureEnv,
  opts: { name: string; visibility?: 'open' | 'secret'; memberIds?: string[] },
): Promise<ProjectDetail> {
  const uniq = Math.random().toString(36).slice(2, 8);
  const res = await env.fx.api(env.alice, 'POST', '/projects', {
    body: {
      name: opts.name,
      ...(env.needsCode ? { code: `PRJ-${env.fx.runId.slice(0, 6)}-${uniq}` } : {}),
      typeId: env.typeId,
      visibility: opts.visibility ?? 'open',
      color: 'blue',
    },
    key: `it-proj-${env.fx.runId}-${uniq}`,
  });
  expect(res.status, await res.clone().text()).toBe(201);
  const project = projectDetailSchema.parse(await res.json());
  const memberKind = (opts.visibility ?? 'open') === 'secret' ? 'member' : 'observer';
  for (const userId of opts.memberIds ?? []) {
    const addRes = await env.fx.api(env.alice, 'POST', `/projects/${project.id}/members`, {
      body: { userId, kind: memberKind },
      key: `it-pm-${userId}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201], await addRes.clone().text()).toContain(addRes.status);
  }
  // Дожидаемся доставки последнего события проекта в outbox (#1443): после #1431
  // быстрый read-only путь `GET /by-project/:id` от имени alice не пересинхронизирует
  // состав канала, если фоновый поллер (250 мс) создал беседу до добавления всех
  // участников — иначе второй участник (`carol`) получал 403/404 при отправке ответа.
  const lastEventType =
    (opts.memberIds?.length ?? 0) > 0
      ? PROJECT_EVENTS.PARTICIPANTS_CHANGED
      : PROJECT_EVENTS.CREATED;
  const lastEventId = await eventIdOf(env.fx.prisma, {
    type: lastEventType,
    aggregateId: project.id,
  });
  await dispatchOwnEvent(env.fx.app.get(EventDispatcher), env.fx.prisma, lastEventId);
  return project;
}

/** Создаёт папку в структуре проекта и возвращает её идентификатор. */
export async function createSpaceNode(
  env: SpaceFixtureEnv,
  projectId: string,
  name: string,
): Promise<string> {
  const res = await env.fx.api(env.alice, 'POST', `/projects/${projectId}/nodes`, {
    body: { name, kindId: env.kindId, parentId: null },
    key: `it-node-${env.fx.runId}-${Math.random().toString(36).slice(2)}`,
  });
  expect(res.status, await res.clone().text()).toBe(201);
  const node = (await res.json()) as { id: string };
  return node.id;
}

/** Очищает проекты, задачи и беседы, созданные в рамках прогона фикстуры. */
export async function cleanupProjectSpaceEnv(env: SpaceFixtureEnv | undefined): Promise<void> {
  if (!env) return;
  await env.fx.quiesce();
  const userIds = Object.values(env.fx.users).map((u) => u.id);
  const projects = await env.fx.prisma.project.findMany({
    where: { creatorId: { in: userIds } },
    select: { id: true },
  });
  const projectIds = projects.map((p) => p.id);
  if (projectIds.length > 0) {
    await env.fx.prisma.task.updateMany({
      where: { projectId: { in: projectIds } },
      data: { projectId: null, nodeId: null },
    });
    await env.fx.prisma.conversation.deleteMany({
      where: { projectId: { in: projectIds } },
    });
    await env.fx.prisma.project.deleteMany({ where: { id: { in: projectIds } } });
  }
  await env.fx.prisma.task.deleteMany({ where: { creatorId: { in: userIds } } });
  await env.fx.prisma.workflow.deleteMany({
    where: { kind: 'personal', ownerId: { in: userIds } },
  });
  await env.fx.cleanup();
}
