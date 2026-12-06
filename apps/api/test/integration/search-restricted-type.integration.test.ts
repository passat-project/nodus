import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Permission,
  searchRequestSchema,
  type AuthUser,
  type SearchRequest,
} from '@nodus/contracts';

import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { SearchIndexService } from '../../src/modules/search/search-index.service.js';
import { SearchService } from '../../src/modules/search/search.service.js';
import { ensureTestDatabase } from './test-db.js';

/**
 * Интеграционная проверка видимости ограниченного типа задачи (`restricted`) в
 * поиске по порталу (#437): в открытом проекте заявку видят участник, его
 * руководитель и обладатель выбранной роли, но посторонний и даже `task.view_all`
 * без выбранной роли — не видят.
 */
const RUN = randomUUID().slice(0, 8);
const WORD = `приват${RUN}`;

describe('Поиск: видимость задач по типу (#437)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let search: SearchService;
  let index: SearchIndexService;

  let lead: AuthUser;
  let employee: AuthUser;
  let outsider: AuthUser;
  let hrUser: AuthUser;

  const ids = {
    projectType: randomUUID(),
    openProject: randomUUID(),
    hrRole: randomUUID(),
    restrictedType: randomUUID(),
    taskRestricted: randomUUID(),
  };

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '2';
    process.env.DATABASE_URL = await ensureTestDatabase(process.cwd());
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();
    prisma = module.get(PrismaService);
    search = module.get(SearchService);
    index = module.get(SearchIndexService);
    await module.get(FeatureFlagService).setEnabled('tasks', true);
    await module.get(FeatureFlagService).setEnabled('projects', true);

    const mkUser = async (name: string) =>
      prisma.user.create({
        data: {
          email: `search-437-${RUN}-${name.toLowerCase()}@example.test`,
          passwordHash: 'x',
          lastName: name,
          firstName: 'Тест',
          displayName: `${name} ${RUN}`,
        },
        select: { id: true, email: true, displayName: true },
      });

    const [l, e, o, h] = await Promise.all([
      mkUser('Lead'),
      mkUser('Emp'),
      mkUser('Outsider'),
      mkUser('Hr'),
    ]);
    await prisma.user.update({ where: { id: e.id }, data: { managerId: l.id } });
    await prisma.role.create({
      data: { id: ids.hrRole, code: `hr-${RUN}`, name: `Кадры ${RUN}` },
    });
    await prisma.userRole.create({
      data: { userId: h.id, roleId: ids.hrRole },
    });

    lead = { ...l, permissions: [] };
    employee = { ...e, permissions: [] };
    outsider = { ...o, permissions: [Permission.TASK_VIEW_ALL] };
    hrUser = { ...h, permissions: [] };

    await prisma.projectType.create({
      data: {
        id: ids.projectType,
        name: `Тип ${RUN}`,
        workflowId: '51000000-0000-4000-8000-000000000001',
      },
    });
    await prisma.project.create({
      data: {
        id: ids.openProject,
        name: `Открытый проект ${RUN}`,
        typeId: ids.projectType,
        workflowId: '51000000-0000-4000-8000-000000000001',
        stageId: '51000000-0000-4000-8100-000000000001',
        managerId: l.id,
        creatorId: l.id,
        visibility: 'open',
      },
    });
    await prisma.processType.create({
      data: {
        id: ids.restrictedType,
        code: `restricted-437-${RUN}`,
        name: `Переработка ${RUN}`,
        category: 'task',
        config: {
          access: {
            view: null,
            create: null,
            taskVisibility: 'restricted',
            taskVisibilityRoles: [ids.hrRole],
          },
        },
      },
    });
    await prisma.task.create({
      data: {
        id: ids.taskRestricted,
        typeId: ids.restrictedType,
        workflowId: randomUUID(),
        stageId: randomUUID(),
        systemState: 'backlog',
        stageOrder: 'a0',
        title: `Заявка ${WORD}`,
        creatorId: employee.id,
        assigneeId: employee.id,
        projectId: ids.openProject,
      },
    });
    await index.indexIds('task', [ids.taskRestricted]);
  }, 180_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.searchDocument.deleteMany({ where: { sourceId: ids.taskRestricted } });
    await prisma.task.deleteMany({ where: { id: ids.taskRestricted } });
    await prisma.processType.deleteMany({ where: { id: ids.restrictedType } });
    await prisma.project.deleteMany({ where: { id: ids.openProject } });
    await prisma.projectType.deleteMany({ where: { id: ids.projectType } });
    await prisma.userRole.deleteMany({ where: { roleId: ids.hrRole } });
    await prisma.role.deleteMany({ where: { id: ids.hrRole } });
    const userIds = [lead?.id, employee?.id, outsider?.id, hrUser?.id].filter((id): id is string =>
      Boolean(id),
    );
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await module?.close();
  }, 120_000);

  const searchTaskIds = async (user: AuthUser) => {
    const res = await search.search(
      user,
      searchRequestSchema.parse({ q: WORD, types: ['task'] }) as SearchRequest,
    );
    return res.items.filter((i) => i.type === 'task').map((i) => i.id);
  };

  it('видна участнику, его руководителю и выбранной роли; скрыта от постороннего даже с task.view_all', async () => {
    expect(await searchTaskIds(employee)).toContain(ids.taskRestricted);
    expect(await searchTaskIds(lead)).toContain(ids.taskRestricted);
    expect(await searchTaskIds(hrUser)).toContain(ids.taskRestricted);
    expect(await searchTaskIds(outsider)).not.toContain(ids.taskRestricted);
  });
});
