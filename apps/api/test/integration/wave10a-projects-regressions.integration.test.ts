import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { NodeKindsRepository } from '../../src/modules/projects/project-node-kinds.repository.js';
import { ProjectTypesRepository } from '../../src/modules/projects/project-types.repository.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Интеграционные регрессионные тесты модуля проектов (PostgreSQL):
 * 1. NULL-безопасная очистка форм типов проектов и видов папок сохраняет системные/декоративные элементы и порядок.
 * 2. Присоединение к ранее закрытому проекту не открывает записи до смены видимости.
 * 3. Удаление папки со строками реестра отклоняется с 409 PROJECT_NODE_NOT_EMPTY.
 * 4. Сохранение схемы проекта с устаревшим baseVersion отклоняется с 409 и не перезаписывает версию.
 * 5. Таблица project_action_holders поддерживает ключ milestone_key после миграции.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'projects: интеграционные регрессии (PostgreSQL)',
  () => {
    let fx: ChatTestFixture<'owner' | 'observer'>;
    let owner: ChatUser;
    let observer: ChatUser;
    let projectTypeId: string;
    let nodeKindId: string;
    const projectIds: string[] = [];
    const createdTypeIds: string[] = [];
    const createdKindIds: string[] = [];
    const createdRegistryIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['owner', 'observer']);
      const flags = fx.app.get(FeatureFlagService);
      for (const flag of ['projects', 'tasks', 'chat', 'registries']) {
        await fx.prisma.featureFlag.upsert({
          where: { key: flag },
          update: { enabled: true },
          create: { key: flag, enabled: true },
        });
        await flags.setEnabled(flag, true);
      }
      const tokens = fx.app.get(TokenService);
      const mint = async (u: ChatUser, permissions: Permission[]): Promise<ChatUser> => ({
        ...u,
        token: await tokens.signAccessToken(
          { id: u.id, email: u.email, displayName: u.displayName, permissions } as AuthUser,
          'integration-test-session',
        ),
      });
      owner = await mint(fx.users.owner, [
        Permission.PROJECT_CREATE,
        Permission.PROJECT_MANAGE,
        Permission.PROJECT_SETUP_MANAGE,
        Permission.TASK_CREATE,
      ]);
      observer = await mint(fx.users.observer, [Permission.PROJECT_CREATE]);

      const typesRes = await fx.api(owner, 'GET', '/projects/types');
      const types = (await typesRes.json()) as { id: string }[];
      projectTypeId = types[0]!.id;

      const kindsRes = await fx.api(owner, 'GET', '/projects/node-kinds');
      const kinds = (await kindsRes.json()) as { id: string }[];
      nodeKindId = kinds[0]!.id;
    }, 120_000);

    afterAll(async () => {
      if (fx) {
        await fx.quiesce();
        if (createdRegistryIds.length > 0) {
          await fx.prisma.registryRow.deleteMany({
            where: { registryId: { in: createdRegistryIds } },
          });
          await fx.prisma.registry.deleteMany({ where: { id: { in: createdRegistryIds } } });
        }
        if (projectIds.length > 0) {
          await fx.prisma.conversation.deleteMany({
            where: { projectId: { in: projectIds }, type: 'project_channel' },
          });
          await fx.prisma.projectActionHolder.deleteMany({
            where: { projectId: { in: projectIds } },
          });
          await fx.prisma.project.deleteMany({ where: { id: { in: projectIds } } });
          await fx.prisma.event.deleteMany({
            where: { aggregateType: 'project', aggregateId: { in: projectIds } },
          });
        }
        if (createdTypeIds.length > 0) {
          await fx.prisma.projectType.deleteMany({ where: { id: { in: createdTypeIds } } });
        }
        if (createdKindIds.length > 0) {
          await fx.prisma.nodeKind.deleteMany({ where: { id: { in: createdKindIds } } });
        }
      }
      await fx?.cleanup();
    });

    it('NULL-безопасное удаление поля из форм сохраняет системные и декоративные элементы в исходном порядке', async () => {
      const typesRepo = fx.app.get(ProjectTypesRepository);
      const kindsRepo = fx.app.get(NodeKindsRepository);
      const targetFieldId = randomUUID();
      const keepFieldId = randomUUID();

      const baseType = await fx.prisma.projectType.findUniqueOrThrow({
        where: { id: projectTypeId },
        select: { workflowId: true },
      });
      const mixedFields = [
        { kind: 'section', id: 'sec-1', title: 'Основные' },
        { kind: 'system', key: 'name' },
        { fieldId: targetFieldId, width: 'half' },
        { kind: 'divider', id: 'div-1' },
        { fieldId: keepFieldId, width: 'full' },
      ];

      const testType = await fx.prisma.projectType.create({
        data: {
          id: randomUUID(),
          name: `Тест формы типа ${fx.runId}`,
          workflowId: baseType.workflowId,
          form: { fields: mixedFields } as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      createdTypeIds.push(testType.id);

      const testKind = await fx.prisma.nodeKind.create({
        data: {
          id: randomUUID(),
          name: `Тест формы вида ${fx.runId}`,
          icon: 'folder',
          color: 'blue',
          config: { form: { fields: mixedFields } } as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      createdKindIds.push(testKind.id);

      await fx.prisma.$transaction(async (tx) => {
        const typeRemoved = await typesRepo.removeFieldFromForm(tx, testType.id, targetFieldId);
        const kindRemoved = await kindsRepo.removeFieldFromForm(tx, testKind.id, targetFieldId);
        expect(typeRemoved).toBe(true);
        expect(kindRemoved).toBe(true);
      });

      const expected = [
        { kind: 'section', id: 'sec-1', title: 'Основные' },
        { kind: 'system', key: 'name' },
        { kind: 'divider', id: 'div-1' },
        { fieldId: keepFieldId, width: 'full' },
      ];
      const updatedType = await fx.prisma.projectType.findUniqueOrThrow({
        where: { id: testType.id },
        select: { form: true },
      });
      const updatedKind = await fx.prisma.nodeKind.findUniqueOrThrow({
        where: { id: testKind.id },
        select: { config: true },
      });
      expect((updatedType.form as { fields: unknown[] }).fields).toEqual(expected);
      expect((updatedKind.config as { form: { fields: unknown[] } }).form.fields).toEqual(expected);
    });

    it('присоединение к раскрытому проекту сохраняет границу истории до смены видимости', async () => {
      const createRes = await fx.api(owner, 'POST', '/projects', {
        body: {
          name: `Проект границы истории ${fx.runId}`,
          code: `W10A-HIST-${fx.runId.slice(0, 6)}`,
          typeId: projectTypeId,
          visibility: 'secret',
          managerId: owner.id,
        },
      });
      expect(createRes.status, await createRes.clone().text()).toBe(201);
      const created = (await createRes.json()) as { id: string };
      projectIds.push(created.id);

      const renameBefore = await fx.api(owner, 'PATCH', `/projects/${created.id}`, {
        body: { name: `Секретное имя ${fx.runId}` },
      });
      expect(renameBefore.status, await renameBefore.clone().text()).toBe(200);

      const revealRes = await fx.api(owner, 'PATCH', `/projects/${created.id}`, {
        body: { visibility: 'open' },
      });
      expect(revealRes.status, await revealRes.clone().text()).toBe(200);

      const renameAfter = await fx.api(owner, 'PATCH', `/projects/${created.id}`, {
        body: { name: `Публичное имя ${fx.runId}` },
      });
      expect(renameAfter.status, await renameAfter.clone().text()).toBe(200);

      const joinRes = await fx.api(observer, 'POST', `/projects/${created.id}/join`, { body: {} });
      expect(joinRes.status, await joinRes.clone().text()).toBe(200);

      const historyRes = await fx.api(observer, 'GET', `/projects/${created.id}/history`);
      expect(historyRes.status, await historyRes.clone().text()).toBe(200);
      const history = (await historyRes.json()) as {
        items: { type: string; payload?: Record<string, unknown> }[];
      };
      const serialized = JSON.stringify(history.items);
      expect(serialized).not.toContain(`Секретное имя ${fx.runId}`);
      expect(serialized).toContain(`Публичное имя ${fx.runId}`);
    });

    it('удаление папки со строками реестра блокируется с 409 PROJECT_NODE_NOT_EMPTY', async () => {
      const baseType = await fx.prisma.projectType.findUniqueOrThrow({
        where: { id: projectTypeId },
        select: { workflowId: true },
      });
      const freeType = await fx.prisma.projectType.create({
        data: {
          id: randomUUID(),
          name: `Свободный тип реестра ${fx.runId}`,
          workflowId: baseType.workflowId,
          folderTreeJson: Prisma.JsonNull,
        },
        select: { id: true },
      });
      createdTypeIds.push(freeType.id);

      const createRes = await fx.api(owner, 'POST', '/projects', {
        body: {
          name: `Проект реестра ${fx.runId}`,
          typeId: freeType.id,
          visibility: 'open',
          managerId: owner.id,
        },
      });
      expect(createRes.status, await createRes.clone().text()).toBe(201);
      const created = (await createRes.json()) as { id: string };
      projectIds.push(created.id);

      const nodeRes = await fx.api(owner, 'POST', `/projects/${created.id}/nodes`, {
        body: { name: `Папка реестра ${fx.runId}`, kindId: nodeKindId },
      });
      expect(nodeRes.status, await nodeRes.clone().text()).toBe(201);
      const node = (await nodeRes.json()) as { id: string };

      const registry = await fx.prisma.registry.create({
        data: {
          id: randomUUID(),
          name: `Реестр ${fx.runId}`,
          createdBy: owner.id,
        },
        select: { id: true },
      });
      createdRegistryIds.push(registry.id);
      await fx.prisma.registryRow.create({
        data: {
          id: randomUUID(),
          registryId: registry.id,
          projectId: created.id,
          nodeId: node.id,
          createdBy: owner.id,
        },
      });

      const removeRes = await fx.api(owner, 'DELETE', `/projects/${created.id}/nodes/${node.id}`);
      expect(removeRes.status).toBe(409);
      const body = (await removeRes.json()) as { code?: string };
      expect(body.code).toBe('PROJECT_NODE_NOT_EMPTY');
    });

    it('сохранение схемы проекта проверяет baseVersion и обновляет project_action_holders с milestone_key', async () => {
      const createRes = await fx.api(owner, 'POST', '/projects', {
        body: {
          name: `Проект схемы ${fx.runId}`,
          code: `W10A-SCH-${fx.runId.slice(0, 6)}`,
          typeId: projectTypeId,
          visibility: 'open',
          managerId: owner.id,
        },
      });
      expect(createRes.status, await createRes.clone().text()).toBe(201);
      const created = (await createRes.json()) as { id: string };
      projectIds.push(created.id);

      const schemeRes = await fx.api(owner, 'GET', `/projects/${created.id}/scheme`);
      expect(schemeRes.status, await schemeRes.clone().text()).toBe(200);
      const scheme = (await schemeRes.json()) as {
        workflow: { version: number };
        folderTree: unknown;
        scheme: unknown;
      };

      const staleRes = await fx.api(owner, 'PUT', `/projects/${created.id}/scheme`, {
        body: {
          reason: 'Проверка конфликта версии схемы',
          baseVersion: scheme.workflow.version + 5,
          folderTree: scheme.folderTree ?? null,
          scheme: scheme.scheme,
        },
      });
      expect(staleRes.status, await staleRes.clone().text()).toBe(409);

      const freshRes = await fx.api(owner, 'PUT', `/projects/${created.id}/scheme`, {
        body: {
          reason: 'Сохранение актуальной версии схемы',
          baseVersion: scheme.workflow.version,
          folderTree: scheme.folderTree ?? null,
          scheme: scheme.scheme,
        },
      });
      expect(freshRes.status, await freshRes.clone().text()).toBe(200);
      const saved = (await freshRes.json()) as { workflow: { version: number } };
      expect(saved.workflow.version).toBe(scheme.workflow.version + 1);

      await fx.prisma.projectActionHolder.upsert({
        where: { projectId_userId: { projectId: created.id, userId: owner.id } },
        create: { projectId: created.id, userId: owner.id, milestoneKey: 'stage-1:tr-1' },
        update: { milestoneKey: 'stage-1:tr-1' },
      });
      const holder = await fx.prisma.projectActionHolder.findUnique({
        where: { projectId_userId: { projectId: created.id, userId: owner.id } },
      });
      expect(holder?.milestoneKey).toBe('stage-1:tr-1');
    });
  },
);
