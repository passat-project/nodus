import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Permission,
  projectFolderTreeOf,
  projectSchemeOf,
  SYSTEM_FIELD_IDS,
} from '@nodus/contracts';

import { TokenService } from '../../src/modules/auth/token.service.js';
import { CatalogBootstrap } from '../../src/modules/workflows/catalog/catalog.bootstrap.js';
import {
  ASSIGNMENT_SEED_FIELD_IDS as F,
  ASSIGNMENT_SEED_REGISTRY_IDS as R,
  ASSIGNMENT_SEED_VIEW_IDS as V,
  CONTRACT_SCHEME_KEYS as K,
  CONTRACT_SEED_EXISTING_IDS as E,
} from '../../src/modules/workflows/catalog/system-catalog-assignments-ids.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Сквозной интеграционный тест системного посева #638 и «Договора» на живой БД (`nodus_night`):
 * 1) проверка наличия всех засеянных сущностей и идемпотентности «засева один раз» (ADR-0021);
 * 2) создание договора с составом → стартовые работы → «Передать задания смежникам» → отклонение без версии
 *    → повторная выдача → принятие с версией 1 → блокировка «Выдано в печать» и обход ГИПом с причиной;
 * 3) автосоздание «Задания сметчикам» при `Сметная документация = true` и его отсутствие при `false`
 *    + принятие и создание связанной работы «Смета».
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

    /** Удобный POST/GET с Bearer-токеном и Idempotency-Key. */
    const auth = (u: ChatUser) => ({
      authorization: `Bearer ${u.token}`,
      'idempotency-key': randomUUID(),
    });

    beforeAll(async () => {
      fx = await setupChatFixture(['gip', 'ar', 'kr', 'ov', 'est', 'estworker']);
      for (const flag of ['projects', 'tasks', 'chat', 'registries']) {
        await fx.prisma.featureFlag.upsert({
          where: { key: flag },
          update: { enabled: true },
          create: { key: flag, enabled: true },
        });
      }
      // Гарантируем, что `default_value` флага `Сметная документация` не стоит в `true` (bool хранит только true / отсутствие ключа) и каталог посеян.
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

    it('посев #638 и «Договора» на месте, идемпотентен и не затирает правки (ADR-0021)', async () => {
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
      expect(await fx.prisma.savedView.findUnique({ where: { id: V.estimates } })).toBeTruthy();

      // Повторный вызов бутстрапа идемпотентен и не плодит дублей.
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
      const stateItems = await fx.prisma.dictionaryItem.findMany({
        where: { dictionary: { code: 'assignment-issue-state' } },
      });
      const stateByCode = new Map(stateItems.map((s) => [s.code!, s.id]));

      /** Строит состав договора (Стадия → Здание → перечисленные комплекты) для POST /projects. */
      const buildFolders = (
        kits: { tempId: string; treeNodeId: string; code: string; mark: string }[],
      ) => [
        {
          tempId: 'st1',
          parentTempId: null,
          treeNodeId: K.treeStage,
          kindId: E.stageNodeKind,
          name: 'Стадия А',
        },
        {
          tempId: 'b1',
          parentTempId: 'st1',
          treeNodeId: K.treeBuilding,
          kindId: E.buildingNodeKind,
          name: 'Корпус 1',
        },
        ...kits.map((k) => ({
          tempId: k.tempId,
          parentTempId: 'b1',
          treeNodeId: k.treeNodeId,
          kindId: E.kitNodeKind,
          name: k.code,
          customFields: {
            [SYSTEM_FIELD_IDS.nodeCode]: k.code,
            [E.markaField]: markByCode.get(k.mark),
          },
        })),
      ];

      // 1. Создаём договор «Сметная документация = да» с составом Стадия → Здание → АР/КЖ/ОВ.
      const createRes = await fx.app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: auth(gip),
        payload: {
          name: `Договор-тест-${randomUUID().slice(0, 6)}`,
          typeId: E.contractProjectType,
          visibility: 'open',
          customFields: {
            [SYSTEM_FIELD_IDS.projectCode]: `T-${randomUUID().slice(0, 6)}`,
            [F.hasEstimates]: true,
            [F.roleLeadAr]: ar.id,
            [F.roleLeadKr]: kr.id,
            [F.roleLeadIos]: ov.id,
            [F.roleEstimator]: est.id,
          },
          composition: {
            folders: buildFolders([
              { tempId: 'k_ar', treeNodeId: K.treeKitsAr, code: 'АР1', mark: 'АР' },
              { tempId: 'k_kr', treeNodeId: K.treeKitsKr, code: 'КЖ1', mark: 'КЖ' },
              { tempId: 'k_ov', treeNodeId: K.treeKitsIos, code: 'ОВ1.1', mark: 'ОВ' },
            ]),
          },
        },
      });
      expect(createRes.statusCode).toBe(201);
      const projectId = (createRes.json() as { id: string }).id;
      createdProjectIds.push(projectId);

      // 2. Стартовые работы «Разработка комплекта» создались у АР, КЖ и ОВ.
      const startTasks = await fx.prisma.task.findMany({ where: { projectId } });
      expect(startTasks).toHaveLength(3);
      const ovTask = startTasks.find((t) => t.assigneeId === ov.id)!;
      expect(ovTask).toBeTruthy();

      // 3. ОВ переводит на «Костяк готов» и открывает доступные действия.
      const execByName = async (
        taskId: string,
        actor: ChatUser,
        name: string,
        body: Record<string, unknown> = {},
      ) => {
        const trs = (
          await fx.app.inject({
            method: 'GET',
            url: `/api/v1/tasks/${taskId}/transitions`,
            headers: auth(actor),
          })
        ).json() as { id: string; name: string }[];
        const tr = trs.find((t) => t.name === name)!;
        return fx.app.inject({
          method: 'POST',
          url: `/api/v1/tasks/${taskId}/transitions/${tr.id}`,
          headers: auth(actor),
          payload: body,
        });
      };
      expect((await execByName(ovTask.id, ov, 'Костяк готов')).statusCode).toBe(200);

      const actionsRes = await fx.app.inject({
        method: 'GET',
        url: `/api/v1/tasks/${ovTask.id}/actions`,
        headers: auth(ov),
      });
      const actionsList = actionsRes.json() as {
        id: string;
        name: string;
        stepInputs: {
          stepId: string;
          picks: { value: string; defaultChecked?: boolean; assignee: { id: string } | null }[];
        }[];
      }[];
      const sendAction = actionsList.find((a) => a.name === 'Передать задания смежникам')!;
      expect(sendAction).toBeTruthy();
      const stepInput = sendAction.stepInputs[0]!;
      expect(stepInput.picks).toHaveLength(2);
      expect(stepInput.picks.every((p) => p.defaultChecked)).toBe(true);

      // 4. Подтверждаем обоих получателей (АР1 и КЖ1) → создано 2 подзадачи «Задание смежнику».
      const sendRes = await fx.app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${ovTask.id}/actions/${sendAction.id}/press`,
        headers: auth(ov),
        payload: {
          form: {
            steps: {
              [stepInput.stepId]: {
                picks: stepInput.picks.map((p) => p.value),
                assignees: Object.fromEntries(
                  stepInput.picks.map((p) => [p.value, p.assignee!.id]),
                ),
              },
            },
          },
        },
      });
      expect(sendRes.statusCode).toBe(200);
      const adjTasks = await fx.prisma.task.findMany({ where: { parentId: ovTask.id } });
      expect(adjTasks).toHaveLength(2);
      const arAdj = adjTasks.find((t) => t.assigneeId === ar.id)!;
      expect(arAdj).toBeTruthy();

      // 5. ОВ выдаёт задание АР → Архитектор отклоняет с причиной (версии нет) → повторная выдача → Принять (версия 1).
      const issueForm = { form: { fields: { customFields: { [F.issueKind]: kindItem.id } } } };
      expect((await execByName(arAdj.id, ov, 'Выдать', issueForm)).statusCode).toBe(200);
      expect(
        (
          await execByName(arAdj.id, ar, 'Отклонить', {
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

      expect((await execByName(arAdj.id, ov, 'Выдать', issueForm)).statusCode).toBe(200);
      expect((await execByName(arAdj.id, ar, 'Принять')).statusCode).toBe(200);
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

      // 6. Доходим ОВ до «Согласовано» и пробуем «Выдать в печать» — блок (КЖ не принял!), ГИП обходит с причиной.
      for (const stepName of [
        'Передать заказчику на просмотр',
        'Получить замечания',
        'Согласовать',
      ]) {
        expect((await execByName(ovTask.id, ov, stepName)).statusCode).toBe(200);
      }
      const blockedPrint = await execByName(ovTask.id, ov, 'Выдать в печать');
      expect(blockedPrint.statusCode).toBe(409);
      const blockedBody = blockedPrint.json() as {
        details?: { reasons?: { totalCount?: number }[] };
      };
      expect(blockedBody.details?.reasons?.[0]?.totalCount).toBe(1);
      expect(
        (
          await execByName(ovTask.id, gip, 'Выдать в печать', {
            override: true,
            reason: 'Согласовано устно с КЖ',
          })
        ).statusCode,
      ).toBe(200);

      // 7. Дожидаемся асинхронного outbox-триггера «Задание сметчикам».
      const estType = await fx.prisma.processType.findUniqueOrThrow({
        where: { code: 'estimator_assignment' },
      });
      let estTask = null as Awaited<ReturnType<typeof fx.prisma.task.findFirst>>;
      for (let i = 0; i < 20; i += 1) {
        estTask = await fx.prisma.task.findFirst({ where: { projectId, typeId: estType.id } });
        if (estTask) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(estTask).toBeTruthy();
      expect(estTask!.assigneeId).toBe(est.id);

      // 8. Сметчик принимает задание и назначает исполнителя сметы → создаётся связанная работа «Смета».
      const estTrs = (
        await fx.app.inject({
          method: 'GET',
          url: `/api/v1/tasks/${estTask!.id}/transitions`,
          headers: auth(est),
        })
      ).json() as { id: string; name: string; stepInputs: { stepId: string }[] }[];
      const acceptEst = estTrs.find((t) => t.name === 'Принять и назначить исполнителя')!;
      const acceptEstRes = await fx.app.inject({
        method: 'POST',
        url: `/api/v1/tasks/${estTask!.id}/transitions/${acceptEst.id}`,
        headers: auth(est),
        payload: {
          form: {
            steps: { [acceptEst.stepInputs[0]!.stepId]: { assignees: { '': estWorker.id } } },
          },
        },
      });
      expect(acceptEstRes.statusCode).toBe(200);
      const estimateType = await fx.prisma.processType.findUniqueOrThrow({
        where: { code: 'estimate' },
      });
      const estimateTask = await fx.prisma.task.findFirst({
        where: { projectId, typeId: estimateType.id },
      });
      expect(estimateTask).toBeTruthy();
      expect(estimateTask!.assigneeId).toBe(estWorker.id);

      // 9. В договоре БЕЗ смет (`Сметная документация: false`) «Задание сметчикам» НЕ создаётся.
      const noEstRes = await fx.app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        headers: auth(gip),
        payload: {
          name: `БезСмет-${randomUUID().slice(0, 6)}`,
          typeId: E.contractProjectType,
          visibility: 'open',
          customFields: {
            [SYSTEM_FIELD_IDS.projectCode]: `NS-${randomUUID().slice(0, 6)}`,
            [F.roleLeadAr]: ar.id,
            [F.roleEstimator]: est.id,
          },
          composition: {
            folders: buildFolders([
              { tempId: 'k_ar', treeNodeId: K.treeKitsAr, code: 'АР2', mark: 'АР' },
            ]),
          },
        },
      });
      expect(noEstRes.statusCode).toBe(201);
      const noEstProjectId = (noEstRes.json() as { id: string }).id;
      createdProjectIds.push(noEstProjectId);
      const noEstKit = await fx.prisma.task.findFirstOrThrow({
        where: { projectId: noEstProjectId },
      });
      for (const s of [
        'Костяк готов',
        'Передать заказчику на просмотр',
        'Получить замечания',
        'Согласовать',
        'Выдать в печать',
      ]) {
        expect((await execByName(noEstKit.id, ar, s)).statusCode).toBe(200);
      }
      await new Promise((r) => setTimeout(r, 400));
      const noEstAssignments = await fx.prisma.task.count({
        where: { projectId: noEstProjectId, typeId: estType.id },
      });
      expect(noEstAssignments).toBe(0);
    });
  },
);
