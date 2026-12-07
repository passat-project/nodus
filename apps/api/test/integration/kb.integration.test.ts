import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorCode,
  Permission,
  kbPageDetailSchema,
  kbPageRevisionListSchema,
  kbProjectKnowledgeSchema,
  kbSpaceDetailSchema,
  kbTreeResponseSchema,
  searchResponseSchema,
} from '@nodus/contracts';

import { EventDispatcher } from '../../src/core/events/event-dispatcher.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';
import { quiesceOutbox } from './outbox-test-utils.js';

/**
 * Интеграционные тесты модуля «База знаний» на живом HTTP + PostgreSQL (#1208):
 * права корпоративных БЗ (включая подотделы), защита секретных и архивных проектов,
 * дерево с защитой от циклов, оптимистичная блокировка версий, история ревизий,
 * индексация в едином поиске `GET /api/v1/search?types=kb_page` и фичефлаг `kb`.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'kb: база знаний, права, дерево и поиск (integration)',
  () => {
    let fx: ChatTestFixture<'admin' | 'member' | 'stranger'>;
    let kbAdmin: ChatUser;
    let member: ChatUser;
    let stranger: ChatUser;
    const createdSpaceIds: string[] = [];
    const createdDepartmentIds: string[] = [];
    const createdProjectIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['admin', 'member', 'stranger']);
      await fx.prisma.featureFlag.upsert({
        where: { key: 'kb' },
        update: { enabled: true },
        create: { key: 'kb', enabled: true },
      });
      await fx.prisma.featureFlag.upsert({
        where: { key: 'projects' },
        update: { enabled: true },
        create: { key: 'projects', enabled: true },
      });
      await fx.app.get(FeatureFlagService).setEnabled('kb', true);
      await fx.app.get(FeatureFlagService).setEnabled('projects', true);

      const sign = async (user: ChatUser, permissions: string[]): Promise<ChatUser> => ({
        ...user,
        token: await fx.app
          .get(TokenService)
          .signAccessToken(
            { id: user.id, email: user.email, displayName: user.displayName, permissions },
            'kb-integration-session',
          ),
      });

      kbAdmin = await sign(fx.users.admin, [
        Permission.DIRECTORY_READ,
        Permission.KB_SPACE_CREATE,
        Permission.KB_MANAGE_ALL,
      ]);
      member = await sign(fx.users.member, [Permission.DIRECTORY_READ]);
      stranger = await sign(fx.users.stranger, [Permission.DIRECTORY_READ]);
    }, 120_000);

    afterAll(async () => {
      if (!fx) return;
      try {
        await fx.app.get(FeatureFlagService).setEnabled('kb', true);
        await quiesceOutbox(fx.app.get(EventDispatcher));
        for (const spaceId of createdSpaceIds) {
          await fx.prisma.kbSpace.delete({ where: { id: spaceId } }).catch(() => undefined);
        }
        for (const projectId of createdProjectIds) {
          await fx.prisma.project.delete({ where: { id: projectId } }).catch(() => undefined);
        }
        for (const deptId of [...createdDepartmentIds].reverse()) {
          await fx.prisma.department.delete({ where: { id: deptId } }).catch(() => undefined);
        }
      } finally {
        await fx?.cleanup();
      }
    });

    it('корпоративная БЗ: доступ по родительскому отделу, скрытие черновиков, поиск Ctrl+K', async () => {
      const parentDept = await fx.prisma.department.create({
        data: { name: `Управление ${fx.runId}`, kind: 'management' },
        select: { id: true },
      });
      const childDept = await fx.prisma.department.create({
        data: { name: `Сектор ${fx.runId}`, kind: 'management', parentId: parentDept.id },
        select: { id: true },
      });
      createdDepartmentIds.push(parentDept.id, childDept.id);
      await fx.prisma.user.update({
        where: { id: member.id },
        data: { departmentId: childDept.id },
      });

      const createSpaceRes = await fx.api(kbAdmin, 'POST', '/kb/spaces', {
        body: {
          kind: 'corporate',
          name: `Стандарты ${fx.runId}`,
          readMode: 'restricted',
          editMode: 'restricted',
          accessRules: [{ subjectKind: 'department', subjectId: parentDept.id, level: 'read' }],
        },
      });
      expect(createSpaceRes.status, await createSpaceRes.clone().text()).toBe(201);
      const space = kbSpaceDetailSchema.parse(await createSpaceRes.json());
      createdSpaceIds.push(space.id);

      // Посторонний получает 404 без оракула; сотрудник подотдела читает, но не правит.
      expect((await fx.api(stranger, 'GET', `/kb/spaces/${space.id}`)).status).toBe(404);
      const memberSpaceRes = await fx.api(member, 'GET', `/kb/spaces/${space.id}`);
      expect(memberSpaceRes.status).toBe(200);
      expect(kbSpaceDetailSchema.parse(await memberSpaceRes.json()).access).toMatchObject({
        canRead: true,
        canEdit: false,
      });

      // Создаём папку, опубликованную статью и черновик с уникальным токеном.
      const uniqueToken = `кбтокен${fx.runId.replace(/[^a-z0-9]/gi, '').slice(0, 8)}`;
      const folderRes = await fx.api(kbAdmin, 'POST', `/kb/spaces/${space.id}/pages`, {
        body: { kind: 'folder', title: 'Регламенты' },
      });
      expect(folderRes.status).toBe(201);
      const folder = kbPageDetailSchema.parse(await folderRes.json());

      const pubRes = await fx.api(kbAdmin, 'POST', `/kb/spaces/${space.id}/pages`, {
        body: {
          kind: 'page',
          parentId: folder.id,
          title: `Инструкция ${uniqueToken}`,
          contentMarkdown: `## Порядок\n\nУникальный термин ${uniqueToken} в тексте.`,
          status: 'published',
        },
      });
      expect(pubRes.status).toBe(201);
      const pubPage = kbPageDetailSchema.parse(await pubRes.json());

      const draftRes = await fx.api(kbAdmin, 'POST', `/kb/spaces/${space.id}/pages`, {
        body: {
          kind: 'page',
          parentId: folder.id,
          title: `Черновик ${uniqueToken}`,
          contentMarkdown: `Скрытый черновик ${uniqueToken}`,
          status: 'draft',
        },
      });
      expect(draftRes.status).toBe(201);
      const draftPage = kbPageDetailSchema.parse(await draftRes.json());

      // Читатель видит опубликованную и НЕ видит чужой черновик.
      expect((await fx.api(member, 'GET', `/kb/pages/${pubPage.id}`)).status).toBe(200);
      expect((await fx.api(member, 'GET', `/kb/pages/${draftPage.id}`)).status).toBe(404);

      // Дожидаемся outbox-индексатора поиска и проверяем выдачу `GET /search?types=kb_page`.
      await quiesceOutbox(fx.app.get(EventDispatcher));

      const memberSearch = await fx.api(
        member,
        'GET',
        `/search?q=${encodeURIComponent(uniqueToken)}&types=kb_page`,
      );
      expect(memberSearch.status).toBe(200);
      const memberHits = searchResponseSchema.parse(await memberSearch.json()).items;
      expect(memberHits.map((hit) => hit.id)).toEqual([pubPage.id]);

      // Постороннему не видна ни одна статья закрытой базы.
      const strangerSearch = await fx.api(
        stranger,
        'GET',
        `/search?q=${encodeURIComponent(uniqueToken)}&types=kb_page`,
      );
      expect(strangerSearch.status).toBe(200);
      expect(searchResponseSchema.parse(await strangerSearch.json()).items).toEqual([]);
    });

    it('дерево, цикл переноса (409), конфликт версий (409) и восстановление ревизии', async () => {
      const spaceRes = await fx.api(kbAdmin, 'POST', '/kb/spaces', {
        body: {
          kind: 'corporate',
          name: `Дерево ${fx.runId}`,
          readMode: 'all',
          editMode: 'restricted',
        },
      });
      const space = kbSpaceDetailSchema.parse(await spaceRes.json());
      createdSpaceIds.push(space.id);

      const root = kbPageDetailSchema.parse(
        await (
          await fx.api(kbAdmin, 'POST', `/kb/spaces/${space.id}/pages`, {
            body: { kind: 'folder', title: 'Корень' },
          })
        ).json(),
      );
      const child = kbPageDetailSchema.parse(
        await (
          await fx.api(kbAdmin, 'POST', `/kb/spaces/${space.id}/pages`, {
            body: {
              kind: 'page',
              parentId: root.id,
              title: 'Статья v1',
              contentMarkdown: 'Текст v1',
            },
          })
        ).json(),
      );

      // Цикл переноса папки в своего потомка → 409 KB_PAGE_CYCLE.
      const cycleRes = await fx.api(kbAdmin, 'POST', `/kb/pages/${root.id}/move`, {
        body: { parentId: child.id, position: 0 },
      });
      expect(cycleRes.status).toBe(409);
      expect(((await cycleRes.json()) as { code: string }).code).toBe(ErrorCode.KB_PAGE_CYCLE);

      // Правка поднимает версию до v2; устаревший expectedVersion=1 → 409 KB_VERSION_CONFLICT.
      const patchV2 = await fx.api(kbAdmin, 'PATCH', `/kb/pages/${child.id}`, {
        body: { title: 'Статья v2', contentMarkdown: 'Текст v2', expectedVersion: 1 },
      });
      expect(patchV2.status).toBe(200);
      expect(kbPageDetailSchema.parse(await patchV2.json()).version).toBe(2);

      const stalePatch = await fx.api(kbAdmin, 'PATCH', `/kb/pages/${child.id}`, {
        body: { contentMarkdown: 'Устаревшая правка', expectedVersion: 1 },
      });
      expect(stalePatch.status).toBe(409);
      expect(((await stalePatch.json()) as { code: string }).code).toBe(
        ErrorCode.KB_VERSION_CONFLICT,
      );

      // Восстановление v1 создаёт v3 (append-only).
      const restoreRes = await fx.api(kbAdmin, 'POST', `/kb/pages/${child.id}/revisions/1/restore`);
      expect(restoreRes.status).toBe(200);
      const restored = kbPageDetailSchema.parse(await restoreRes.json());
      expect(restored.version).toBe(3);
      expect(restored.contentMarkdown).toBe('Текст v1');

      const revs = kbPageRevisionListSchema.parse(
        await (await fx.api(kbAdmin, 'GET', `/kb/pages/${child.id}/revisions`)).json(),
      );
      expect(revs.items.map((r) => r.version)).toEqual([3, 2, 1]);

      // Перенос статьи в корень и проверка дерева.
      const movedRes = await fx.api(kbAdmin, 'POST', `/kb/pages/${child.id}/move`, {
        body: { parentId: null, position: 0 },
      });
      expect(movedRes.status).toBe(200);
      const tree = kbTreeResponseSchema.parse(await movedRes.json());
      expect(tree.items.find((item) => item.id === child.id)?.parentId).toBeNull();
    });

    it('проектная БЗ: секретный проект скрыт даже от kb.manage_all, архивный — read-only (409)', async () => {
      const projectType = await fx.prisma.projectType.findFirst({
        select: { id: true, workflowId: true },
      });
      expect(projectType).toBeTruthy();
      const initialStage = await fx.prisma.workflowStage.findFirstOrThrow({
        where: { workflowId: projectType!.workflowId, isInitial: true },
        select: { id: true, systemState: true },
      });
      const secretProject = await fx.prisma.project.create({
        data: {
          name: `Секретный ${fx.runId}`,
          typeId: projectType!.id,
          workflowId: projectType!.workflowId,
          stageId: initialStage.id,
          systemState: initialStage.systemState,
          managerId: member.id,
          creatorId: member.id,
          visibility: 'secret',
          status: 'active',
          participants: {
            create: [{ userId: member.id, source: 'manager' }],
          },
        },
        select: { id: true },
      });
      createdProjectIds.push(secretProject.id);

      // Руководитель проекта создаёт проектную БЗ.
      const createRes = await fx.api(member, 'POST', '/kb/spaces', {
        body: { kind: 'project', projectId: secretProject.id },
      });
      expect(createRes.status, await createRes.clone().text()).toBe(201);
      const projectSpace = kbSpaceDetailSchema.parse(await createRes.json());
      createdSpaceIds.push(projectSpace.id);

      // Держатель kb.manage_all НЕ участник секретного проекта — 404!
      expect((await fx.api(kbAdmin, 'GET', `/kb/spaces/${projectSpace.id}`)).status).toBe(404);
      expect((await fx.api(kbAdmin, 'GET', `/kb/projects/${secretProject.id}`)).status).toBe(404);

      // Вкладка проекта отдаёт собственную БЗ участнику.
      const projKbRes = await fx.api(member, 'GET', `/kb/projects/${secretProject.id}`);
      expect(projKbRes.status).toBe(200);
      expect(kbProjectKnowledgeSchema.parse(await projKbRes.json()).ownSpace?.id).toBe(
        projectSpace.id,
      );

      // Перевод проекта в архив замораживает проектную БЗ (409 KB_SPACE_READ_ONLY).
      await fx.prisma.project.update({
        where: { id: secretProject.id },
        data: { status: 'archived', archivedAt: new Date() },
      });
      const frozenRes = await fx.api(member, 'POST', `/kb/spaces/${projectSpace.id}/pages`, {
        body: { kind: 'page', title: 'Не должно создаться' },
      });
      expect(frozenRes.status).toBe(409);
      expect(((await frozenRes.json()) as { code: string }).code).toBe(
        ErrorCode.KB_SPACE_READ_ONLY,
      );
    });

    it('при выключенном фичефлаге kb маршруты /kb/* отвечают 404', async () => {
      await fx.app.get(FeatureFlagService).setEnabled('kb', false);
      try {
        const res = await fx.api(kbAdmin, 'GET', '/kb/spaces');
        expect(res.status).toBe(404);
      } finally {
        await fx.app.get(FeatureFlagService).setEnabled('kb', true);
      }
    });
  },
);
