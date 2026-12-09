import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Permission, projectFolderTreeOf, projectSchemeOf } from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { CatalogBootstrap } from '../../src/modules/workflows/catalog/catalog.bootstrap.js';
import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  ASSIGNMENT_SEED_REGISTRY_IDS as R,
  ASSIGNMENT_SEED_VIEW_IDS as V,
  CONTRACT_SCHEME_KEYS as K,
  CONTRACT_SEED_EXISTING_IDS as E,
} from '../../src/modules/workflows/catalog/system-catalog-assignments-ids.js';
import {
  authHeaders,
  createContractProject,
  execTransitionByName,
  moveContractToDesign,
  pressActionWithAllPicks,
  waitForTaskOfType,
} from './assignments-seed.integration.helpers.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Сквозной интеграционный тест системного посева #638 и «Договора» на живой БД:
 * 1) наличие, идемпотентность (ADR-0021), права реестра «Выдачи заданий» и доступность списка «Сметы»;
 * 2) договор со сметами → стартовые работы → «Передать задания смежникам» → отклонение/принятие с версией 1
 *    → защита `version` (readOnly) → блок «Выдать в печать» и обход ГИПом → «Задание сметчикам» → «Смета»;
 * 3) договор без смет — «Задание сметчикам» не создаётся.
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'Посев #638 и сквозной поток заданий (integration)',
  () => {
    let fx: ChatTestFixture<'gip' | 'ar' | 'kr' | 'ov' | 'est' | 'estworker'>;
    let gip: ChatUser;
    let ar: ChatUser;
    let kr: ChatUser;
    let ov: ChatUser;
    let est: ChatUser;
    let estWorker: ChatUser;
    const createdProjectIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['gip', 'ar', 'kr', 'ov', 'est', 'estworker']);
      for (const flag of ['projects', 'tasks', 'chat', 'registries']) {
        await fx.prisma.featureFlag.upsert({
          where: { key: flag },
          update: { enabled: true },
          create: { key: flag, enabled: true },
        });
      }
      await fx.prisma.$executeRaw`
      UPDATE "field_definitions" SET "default_value" = NULL WHERE "id" = ${F.hasEstimates}::uuid
    `;
      await fx.app.get(CatalogBootstrap).ensure();

      const tokens = fx.app.get(TokenService);
      const mint = async (u: ChatUser, perms: Permission[]): Promise<ChatUser> => ({
        ...u,
        token: await tokens.signAccessToken(
          { id: u.id, email: u.email, displayName: u.displayName, permissions: perms },
          'assignments-seed-integration',
        ),
      });
      const base = [Permission.PROJECT_CREATE, Permission.TASK_CREATE, Permission.TASK_VIEW_ALL];
      gip = await mint(fx.users.gip, [
        ...base,
        Permission.PROJECT_MANAGE,
        Permission.WORKFLOW_MANAGE,
      ]);
      ar = await mint(fx.users.ar, base);
      kr = await mint(fx.users.kr, base);
      ov = await mint(fx.users.ov, base);
      est = await mint(fx.users.est, base);
      estWorker = await mint(fx.users.estworker, base);
    });

    afterAll(async () => {
      for (const id of createdProjectIds) {
        await fx.prisma.task.deleteMany({ where: { projectId: id } }).catch(() => undefined);
        await fx.prisma.project.deleteMany({ where: { id } }).catch(() => undefined);
      }
      await fx?.cleanup();
    });

    it('посев #638 и «Договора» на месте, идемпотентен, список «Сметы» доступен, ручная запись в реестр закрыта', async () => {
      const types = await fx.prisma.processType.findMany({
        where: {
          code: { in: ['kit', 'chg', 'adjacent_assignment', 'estimator_assignment', 'estimate'] },
        },
      });
      expect(types).toHaveLength(5);
      for (const t of types) {
        const cfg = t.config as {
          creation?: { withoutProject?: boolean; excludedProjectTypeIds?: string[] };
        };
        expect(cfg.creation?.withoutProject).toBe(false);
        expect(cfg.creation?.excludedProjectTypeIds ?? []).toContain(E.topicProjectType);
      }

      const contract = await fx.prisma.projectType.findUniqueOrThrow({
        where: { code: 'contract' },
      });
      expect(projectFolderTreeOf(contract.folderTreeJson)).toHaveLength(5);
      expect(projectSchemeOf(contract.schemeJson).areas).toHaveLength(3);
      expect(projectSchemeOf(contract.schemeJson).cards).toHaveLength(12);
      expect(await fx.prisma.registry.findUnique({ where: { id: R.issues } })).toBeTruthy();

      // SEC-3: системный список «Сметы» (type_default типа проекта «Договор») доступен обычному сотруднику.
      const viewRes = await fx.app.inject({
        method: 'GET',
        url: `/api/v1/views/${V.estimates}`,
        headers: authHeaders(ar),
      });
      expect(viewRes.statusCode).toBe(200);

      // SEC-1: прямой POST в аудит-реестр «Выдачи заданий» запрещён обычному пользователю (403).
      const forgedRow = await fx.app.inject({
        method: 'POST',
        url: `/api/v1/registries/${R.issues}/rows`,
        headers: authHeaders(ar),
        payload: { customFields: {} },
      });
      expect(forgedRow.statusCode).toBe(403);

      await fx.app.get(CatalogBootstrap).ensure();
      const afterTypes = await fx.prisma.processType.count({
        where: { code: { in: ['adjacent_assignment', 'estimator_assignment', 'estimate'] } },
      });
      expect(afterTypes).toBe(3);
    });

    it('сквозной сценарий: состав → задания смежникам → отклонение/принятие → гейт печати → сметчики и смета', async () => {
      const markItems = await fx.prisma.dictionaryItem.findMany({
        where: { dictionary: { code: 'set-mark' }, code: { in: ['АР', 'КЖ', 'ОВ'] } },
      });
      const markByCode = new Map(markItems.map((m) => [m.code!, m.id]));
      const kindItem = await fx.prisma.dictionaryItem.findFirstOrThrow({
        where: { dictionary: { code: 'assignment-issue-kind' }, code: 'new_revision' },
      });
      const stateByCode = new Map(
        (
          await fx.prisma.dictionaryItem.findMany({
            where: { dictionary: { code: 'assignment-issue-state' } },
          })
        ).map((s) => [s.code!, s.id]),
      );

      // 1. Создаём договор в «Подготовке» (0 задач) → переводим «В проектирование» → 3 работы комплектов.
      const createRes = await createContractProject(fx, gip, markByCode, {
        namePrefix: 'Договор-тест',
        codePrefix: 'T',
        customFields: {
          [F.hasEstimates]: true,
          [F.roleLeadAr]: ar.id,
          [F.roleLeadKr]: kr.id,
          [F.roleLeadIos]: ov.id,
          [F.roleEstimator]: est.id,
        },
        kits: [
          { tempId: 'k_ar', treeNodeId: K.treeKitsAr, code: 'АР1', mark: 'АР' },
          { tempId: 'k_kr', treeNodeId: K.treeKitsKr, code: 'КЖ1', mark: 'КЖ' },
          { tempId: 'k_ov', treeNodeId: K.treeKitsIos, code: 'ОВ1.1', mark: 'ОВ' },
        ],
      });
      expect(createRes.statusCode).toBe(201);
      const projectId = (createRes.json() as { id: string }).id;
      createdProjectIds.push(projectId);

      expect(await fx.prisma.task.count({ where: { projectId } })).toBe(0);
      const startTasks = await moveContractToDesign(fx, projectId, gip, 3);
      expect(startTasks).toHaveLength(3);
      const ovTask = startTasks.find((t) => t.assigneeId === ov.id)!;

      // 2. ОВ → «Костяк готов» → «Передать задания смежникам» → 2 подзадачи АР1 и КЖ1.
      expect((await execTransitionByName(fx, ovTask.id, ov, 'Костяк готов')).statusCode).toBe(200);
      const { picks, res: sendRes } = await pressActionWithAllPicks(
        fx,
        ovTask.id,
        ov,
        'Передать задания смежникам',
      );
      expect(picks).toHaveLength(2);
      expect(picks.every((p) => p.defaultChecked)).toBe(true);
      expect(sendRes.statusCode).toBe(200);
      const adjTasks = await fx.prisma.task.findMany({ where: { parentId: ovTask.id } });
      expect(adjTasks).toHaveLength(2);
      const arAdj = adjTasks.find((t) => t.assigneeId === ar.id)!;

      // 3. SEC-1/SEC-2: ручная подделка поля «Версия» через POST /tasks и PATCH отклоняется (422).
      const forgeCreate = await fx.app.inject({
        method: 'POST',
        url: '/api/v1/tasks',
        headers: authHeaders(ov),
        payload: {
          title: 'Подделка версии при создании',
          typeId: arAdj.typeId,
          projectId,
          customFields: { [F.version]: 99 },
        },
      });
      expect(forgeCreate.statusCode).toBe(422);
      const forgeVer = await fx.app.inject({
        method: 'PATCH',
        url: `/api/v1/tasks/${arAdj.id}`,
        headers: authHeaders(ov),
        payload: { customFields: { [F.version]: 99 } },
      });
      expect(forgeVer.statusCode).toBe(422);

      // 4. Выдать → Отклонить (без версии) → Выдать → Принять (Версия 1).
      const issueForm = { form: { fields: { customFields: { [F.issueKind]: kindItem.id } } } };
      expect((await execTransitionByName(fx, arAdj.id, ov, 'Выдать', issueForm)).statusCode).toBe(
        200,
      );
      expect(
        (
          await execTransitionByName(fx, arAdj.id, ar, 'Отклонить', {
            form: { fields: { customFields: { [F.rejectReason]: 'Уточнить отметки' } } },
          })
        ).statusCode,
      ).toBe(200);
      const rowsAfterReject = await fx.prisma.registryRow.findMany({
        where: { registryId: R.issues, taskId: arAdj.id },
      });
      expect(rowsAfterReject).toHaveLength(1);
      expect((rowsAfterReject[0]!.customFields as Record<string, unknown>)[F.rowState]).toBe(
        stateByCode.get('rejected'),
      );
      expect(
        (rowsAfterReject[0]!.customFields as Record<string, unknown>)[F.rowVersion],
      ).toBeUndefined();

      expect((await execTransitionByName(fx, arAdj.id, ov, 'Выдать', issueForm)).statusCode).toBe(
        200,
      );
      expect((await execTransitionByName(fx, arAdj.id, ar, 'Принять')).statusCode).toBe(200);
      const rowsAfterAccept = await fx.prisma.registryRow.findMany({
        where: { registryId: R.issues, taskId: arAdj.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(rowsAfterAccept).toHaveLength(2);
      expect((rowsAfterAccept[1]!.customFields as Record<string, unknown>)[F.rowState]).toBe(
        stateByCode.get('accepted'),
      );
      expect((rowsAfterAccept[1]!.customFields as Record<string, unknown>)[F.rowVersion]).toBe(
        'Версия 1',
      );

      // 5. Гейт «Выдать в печать» блокирует ОВ (1 непринятое КЖ), ГИП обходит с причиной → «Задание сметчикам» → «Смета».
      for (const s of ['Передать заказчику на просмотр', 'Получить замечания', 'Согласовать']) {
        expect((await execTransitionByName(fx, ovTask.id, ov, s)).statusCode).toBe(200);
      }
      const blocked = await execTransitionByName(fx, ovTask.id, ov, 'Выдать в печать');
      expect(blocked.statusCode).toBe(409);
      expect(
        (blocked.json() as { details?: { reasons?: { totalCount?: number }[] } }).details
          ?.reasons?.[0]?.totalCount,
      ).toBe(1);
      expect(
        (
          await execTransitionByName(fx, ovTask.id, gip, 'Выдать в печать', {
            override: true,
            reason: 'Согласовано устно',
          })
        ).statusCode,
      ).toBe(200);

      const estType = await fx.prisma.processType.findUniqueOrThrow({
        where: { code: 'estimator_assignment' },
      });
      const estTask = await waitForTaskOfType(fx, projectId, estType.id);
      expect(estTask?.assigneeId).toBe(est.id);

      const estTrs = (
        await fx.app.inject({
          method: 'GET',
          url: `/api/v1/tasks/${estTask!.id}/transitions`,
          headers: authHeaders(est),
        })
      ).json() as { id: string; name: string; stepInputs: { stepId: string }[] }[];
      const acceptEst = estTrs.find((t) => t.name === 'Принять и назначить исполнителя')!;
      expect(
        (
          await fx.app.inject({
            method: 'POST',
            url: `/api/v1/tasks/${estTask!.id}/transitions/${acceptEst.id}`,
            headers: authHeaders(est),
            payload: {
              form: {
                steps: { [acceptEst.stepInputs[0]!.stepId]: { assignees: { '': estWorker.id } } },
              },
            },
          })
        ).statusCode,
      ).toBe(200);
      const estimateType = await fx.prisma.processType.findUniqueOrThrow({
        where: { code: 'estimate' },
      });
      expect(
        (await fx.prisma.task.findFirst({ where: { projectId, typeId: estimateType.id } }))
          ?.assigneeId,
      ).toBe(estWorker.id);

      // 6. Договор БЕЗ смет → «Задание сметчикам» не появляется.
      const noEstRes = await createContractProject(fx, gip, markByCode, {
        namePrefix: 'БезСмет',
        codePrefix: 'NS',
        customFields: { [F.roleLeadAr]: ar.id, [F.roleEstimator]: est.id },
        kits: [{ tempId: 'k_ar', treeNodeId: K.treeKitsAr, code: 'АР2', mark: 'АР' }],
      });
      expect(noEstRes.statusCode).toBe(201);
      const noEstProjectId = (noEstRes.json() as { id: string }).id;
      createdProjectIds.push(noEstProjectId);
      const [noEstKit] = await moveContractToDesign(fx, noEstProjectId, gip, 1);
      expect(noEstKit).toBeTruthy();
      for (const s of [
        'Костяк готов',
        'Передать заказчику на просмотр',
        'Получить замечания',
        'Согласовать',
        'Выдать в печать',
      ]) {
        expect((await execTransitionByName(fx, noEstKit!.id, ar, s)).statusCode).toBe(200);
      }
      await new Promise((r) => setTimeout(r, 400));
      expect(
        await fx.prisma.task.count({ where: { projectId: noEstProjectId, typeId: estType.id } }),
      ).toBe(0);
    });
  },
);
