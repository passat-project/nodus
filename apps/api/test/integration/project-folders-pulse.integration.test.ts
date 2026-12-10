import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ancestorFieldKey,
  Permission,
  SYSTEM_FIELD_IDS,
  type FolderListItem,
  type ListResult,
  type ProjectType,
  type SavedView,
} from '@nodus/contracts';

import { TransactionRunner } from '../../src/core/database/transaction-runner.js';
import { TokenService } from '../../src/modules/auth/token.service.js';
import { FolderIndicatorRecalcService } from '../../src/modules/projects/indicators/folder-indicator-recalc.service.js';
import { CatalogBootstrap } from '../../src/modules/workflows/catalog/catalog.bootstrap.js';
import {
  ASSIGNMENT_SEED_VIEW_IDS as V,
  CONTRACT_SEED_EXISTING_IDS as E,
} from '../../src/modules/workflows/catalog/system-catalog-assignments-ids.js';
import { KIT_SEED_INDICATOR_IDS as KI } from '../../src/modules/workflows/catalog/system-catalog-kit-ids.js';
import { authHeaders } from './assignments-seed.integration.helpers.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/** Интеграционная проверка #469: посев «Пульса», `ancestor.*`, порядок по дереву, итоги `filled`/`sum`, CSV и видимость. */
describe.skipIf(!process.env.DATABASE_URL)(
  'Пульс проекта на списке папок (#469, integration)',
  () => {
    let fx: ChatTestFixture<'manager' | 'member'>;
    let manager: ChatUser;
    let member: ChatUser;
    let markArId: string;
    const createdProjectIds: string[] = [];
    const createdTypeIds: string[] = [];

    const createOpenTopic = async (name: string): Promise<string> => {
      const r = await fx.app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: { ...authHeaders(manager), 'idempotency-key': `p469-${name}-${Date.now()}` },
        payload: { name, typeId: E.topicProjectType, visibility: 'open' },
      });
      expect(r.statusCode).toBe(201);
      const id = (r.json() as { id: string }).id;
      createdProjectIds.push(id);
      return id;
    };

    const createNode = async (
      projectId: string,
      name: string,
      kindId: string,
      parentId?: string,
    ): Promise<string> => {
      const customFields =
        kindId === E.kitNodeKind
          ? { [E.markaField]: markArId, [SYSTEM_FIELD_IDS.nodeCode]: `K-${name}` }
          : undefined;
      const r = await fx.app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/nodes`,
        headers: { ...authHeaders(manager), 'idempotency-key': `n469-${name}-${Date.now()}` },
        payload: {
          name,
          kindId,
          ...(parentId ? { parentId } : {}),
          ...(customFields ? { customFields } : {}),
        },
      });
      expect(r.statusCode).toBe(201);
      return (r.json() as { id: string }).id;
    };

    const queryFolders = async (projectId: string, qs: Record<string, unknown>) => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(qs)) {
        params.set(k, typeof v === 'string' ? v : JSON.stringify(v));
      }
      const res = await fx.app.inject({
        method: 'GET',
        url: `/api/v1/projects/${projectId}/folders?${params.toString()}`,
        headers: authHeaders(member),
      });
      expect(res.statusCode).toBe(200);
      return res.json() as ListResult<FolderListItem>;
    };

    beforeAll(async () => {
      fx = await setupChatFixture(['manager', 'member']);
      for (const flag of ['projects', 'tasks', 'chat', 'registries']) {
        await fx.prisma.featureFlag.upsert({
          where: { key: flag },
          update: { enabled: true },
          create: { key: flag, enabled: true },
        });
      }
      await fx.app.get(CatalogBootstrap).ensure();
      markArId = (
        await fx.prisma.dictionaryItem.findFirstOrThrow({
          where: { dictionary: { is: { code: 'set-mark' } } },
        })
      ).id;

      const tokens = fx.app.get(TokenService);
      const mint = async (u: ChatUser, perms: Permission[]): Promise<ChatUser> => ({
        ...u,
        token: await tokens.signAccessToken(
          { id: u.id, email: u.email, displayName: u.displayName, permissions: perms },
          'pulse-469-integration',
        ),
      });
      manager = await mint(fx.users.manager, [
        Permission.PROJECT_CREATE,
        Permission.PROJECT_MANAGE,
        Permission.PROJECT_SETUP_MANAGE,
        Permission.TASK_CREATE,
        Permission.TASK_VIEW_ALL,
        Permission.WORKFLOW_MANAGE,
      ]);
      member = await mint(fx.users.member, [Permission.TASK_CREATE]);
    });

    afterAll(async () => {
      for (const id of createdProjectIds) {
        await fx.prisma.task.deleteMany({ where: { projectId: id } }).catch(() => undefined);
        await fx.prisma.project.deleteMany({ where: { id } }).catch(() => undefined);
      }
      for (const id of createdTypeIds) {
        await fx.prisma.processType.deleteMany({ where: { id } }).catch(() => undefined);
      }
      await fx?.cleanup();
    });

    it('посев вкладки «Пульс» в «Договоре», группировка по зданию/стадии, итог filled и CSV', async () => {
      const ptRes = await fx.app.inject({
        method: 'GET',
        url: '/api/v1/projects/types',
        headers: authHeaders(manager),
      });
      expect(ptRes.statusCode).toBe(200);
      const contract = (ptRes.json() as ProjectType[]).find((t) => t.id === E.contractProjectType);
      expect(contract?.defaultTabs?.[0]).toMatchObject({
        title: 'Пульс',
        source: { kind: 'saved_view', viewId: V.pulse, scope: 'project' },
      });

      const viewRes = await fx.app.inject({
        method: 'GET',
        url: `/api/v1/views/${V.pulse}`,
        headers: authHeaders(member),
      });
      expect(viewRes.statusCode).toBe(200);
      expect((viewRes.json() as SavedView).group).toEqual({
        field: ancestorFieldKey(E.buildingNodeKind),
      });

      const projectId = await createOpenTopic(`Пульс-469 ${Date.now()}`);
      const stage = await createNode(projectId, 'Стадия А', E.stageNodeKind);
      const b2 = await createNode(
        projectId,
        'Здание 2 (первое в дереве)',
        E.buildingNodeKind,
        stage,
      );
      const b1 = await createNode(
        projectId,
        'Здание 1 (второе в дереве)',
        E.buildingNodeKind,
        stage,
      );
      const k2a = await createNode(projectId, 'Комплект 2А', E.kitNodeKind, b2);
      const k2b = await createNode(projectId, 'Комплект 2Б', E.kitNodeKind, b2);
      const k1a = await createNode(projectId, 'Комплект 1А', E.kitNodeKind, b1);
      const kLoose = await createNode(projectId, 'Комплект без здания', E.kitNodeKind, stage);

      await fx.prisma.projectNode.update({
        where: { id: k2a },
        data: {
          indicatorValues: {
            [KI.issued]: { kind: 'summary', v: 'Выдано' },
            [KI.totalHours]: { kind: 'summary', v: 12 },
          },
        },
      });
      await fx.prisma.projectNode.update({
        where: { id: k1a },
        data: { indicatorValues: { [KI.totalHours]: { kind: 'summary', v: 8 } } },
      });

      const byBuilding = await queryFolders(projectId, {
        filter: [{ kind: 'type_is', typeId: E.kitNodeKind }],
        group: { field: ancestorFieldKey(E.buildingNodeKind) },
        totals: [
          { fn: 'count' },
          { fn: 'filled', field: `ind.${KI.issued}` },
          { fn: 'sum', field: `ind.${KI.totalHours}` },
          { fn: 'filled', field: 'kind' },
        ],
      });
      expect(byBuilding.items.map((i) => i.id)).toEqual([k2a, k2b, k1a, kLoose]);
      expect(byBuilding.items[0]?.ancestors?.[E.buildingNodeKind]).toEqual({
        id: b2,
        name: 'Здание 2 (первое в дереве)',
      });
      expect(byBuilding.groups?.map((g) => g.key)).toEqual([b2, b1, null]);
      expect(byBuilding.groups?.[0]?.totals.map((t) => t.value)).toEqual([2, 1, 12, 2]);
      expect(byBuilding.groups?.[1]?.totals.map((t) => t.value)).toEqual([1, 0, 8, 1]);
      expect(byBuilding.groups?.[2]?.totals.map((t) => t.value)).toEqual([1, 0, 0, 1]);
      expect(byBuilding.totals?.map((t) => t.value)).toEqual([4, 1, 20, 4]);

      const byStage = await queryFolders(projectId, {
        filter: [
          { kind: 'type_is', typeId: E.kitNodeKind },
          { kind: 'field', field: ancestorFieldKey(E.buildingNodeKind), op: 'eq', value: b2 },
        ],
        group: { field: ancestorFieldKey(E.stageNodeKind) },
      });
      expect(byStage.items.map((i) => i.id)).toEqual([k2a, k2b]);
      expect(byStage.groups?.map((g) => g.key)).toEqual([stage]);

      const csvRes = await fx.app.inject({
        method: 'POST',
        url: '/api/v1/views/export',
        headers: { ...authHeaders(member), 'idempotency-key': `csv469-${Date.now()}` },
        payload: {
          entity: 'folder',
          scope: { kind: 'project', projectId },
          filter: [{ kind: 'type_is', typeId: E.kitNodeKind }],
          sort: [],
          columns: [
            { field: 'name' },
            { field: ancestorFieldKey(E.buildingNodeKind) },
            { field: `ind.${KI.totalHours}` },
          ],
        },
      });
      expect([200, 201]).toContain(csvRes.statusCode);
      const exportResult = csvRes.json() as { status: string; url: string };
      expect(exportResult.status).toBe('done');
      const fileRes = await fx.app.inject({
        method: 'GET',
        url: exportResult.url,
        headers: authHeaders(member),
      });
      expect(fileRes.statusCode).toBe(200);
      expect(fileRes.body).toContain('Здание');
      expect(fileRes.body).toContain('Здание 2 (первое в дереве)');
      expect(fileRes.body).toContain('Комплект 2А');
    });

    it('безопасность #469: конфиденциальная и ограниченная задача не утекают в показатели и итоги', async () => {
      const projectId = await createOpenTopic(`Пульс-Sec ${Date.now()}`);
      const nodeId = await createNode(projectId, 'Комплект Секретный', E.kitNodeKind);

      const restrictedType = await fx.prisma.processType.create({
        data: {
          code: `restricted_469_${Date.now()}`,
          name: `Закрытый тип 469 ${Date.now()}`,
          category: 'task',
          config: { access: { view: ['00000000-0000-4000-8000-000000000099'], create: null } },
        },
      });
      createdTypeIds.push(restrictedType.id);

      const kitType = await fx.prisma.processType.findFirstOrThrow({ where: { code: 'kit' } });
      const taskWf = await fx.prisma.workflow.findFirstOrThrow({
        where: { kind: 'task' },
        include: { stages: { take: 1 } },
      });
      await fx.prisma.task.createMany({
        data: [
          {
            title: 'Закрытая работа',
            projectId,
            nodeId,
            typeId: restrictedType.id,
            workflowId: taskWf.id,
            stageId: taskWf.stages[0]!.id,
            stageOrder: 'a1',
            systemState: 'in_progress',
            creatorId: manager.id,
            assigneeId: manager.id,
            spentMinutes: 600,
          },
          {
            title: 'Конфиденциальная работа',
            projectId,
            nodeId,
            typeId: kitType.id,
            workflowId: taskWf.id,
            stageId: taskWf.stages[0]!.id,
            stageOrder: 'a2',
            systemState: 'in_progress',
            creatorId: manager.id,
            assigneeId: manager.id,
            confidential: true,
            spentMinutes: 300,
          },
        ],
      });

      await fx.app
        .get(TransactionRunner)
        .run((tx) =>
          fx.app.get(FolderIndicatorRecalcService).recalcNode(tx, projectId, nodeId, null),
        );

      const body = await queryFolders(projectId, {
        filter: [{ kind: 'type_is', typeId: E.kitNodeKind }],
        totals: [{ fn: 'sum', field: `ind.${KI.totalHours}` }],
      });
      expect(body.items).toHaveLength(1);
      expect(body.items[0]?.indicatorValues?.[KI.mainWork]).toBeNull();
      expect(body.totals?.map((t) => t.value)).toEqual([0]);
    });
  },
);
