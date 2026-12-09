import { randomUUID } from 'node:crypto';
import { SYSTEM_FIELD_IDS } from '@nodus/contracts';

import {
  CONTRACT_SCHEME_KEYS as K,
  CONTRACT_SEED_EXISTING_IDS as E,
} from '../../src/modules/workflows/catalog/system-catalog-assignments-ids.js';
import type { ChatTestFixture, ChatUser } from './chat-fixtures.js';

/** Вспомогательные хелперы интеграционного теста посева #638 (I5 — держим тест ≤ 260 строк). */

export const authHeaders = (u: ChatUser) => ({
  authorization: `Bearer ${u.token}`,
  'idempotency-key': randomUUID(),
});

/** Строит состав договора (Стадия → Позиция по генплану → перечисленные комплекты) для POST /projects. */
export function buildContractFolders(
  markByCode: ReadonlyMap<string, string>,
  stageOptionId: string,
  kits: readonly { tempId: string; treeNodeId: string; code: string; mark: string }[],
) {
  return [
    {
      tempId: 'st1',
      parentTempId: null,
      treeNodeId: K.treeStage,
      kindId: E.stageNodeKind,
      name: 'Архитектурная (А)',
      optionId: stageOptionId,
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
      customFields: { [SYSTEM_FIELD_IDS.nodeCode]: k.code, [E.markaField]: markByCode.get(k.mark) },
    })),
  ];
}

/** Узкий тип ответа `app.inject` без транзитивной зависимости на `light-my-request` (TS2742). */
export interface InjectRes {
  statusCode: number;
  json: <T = unknown>() => T;
}

/** Выполняет переход задачи по его отображаемому имени от лица указанного пользователя. */
export async function execTransitionByName(
  fx: ChatTestFixture<string>,
  taskId: string,
  actor: ChatUser,
  name: string,
  body: Record<string, unknown> = {},
): Promise<InjectRes> {
  const trs = (
    await fx.app.inject({
      method: 'GET',
      url: `/api/v1/tasks/${taskId}/transitions`,
      headers: authHeaders(actor),
    })
  ).json() as { id: string; name: string }[];
  const tr = trs.find((t) => t.name === name)!;
  return fx.app.inject({
    method: 'POST',
    url: `/api/v1/tasks/${taskId}/transitions/${tr.id}`,
    headers: authHeaders(actor),
    payload: body,
  });
}

/** Создаёт договор с указанным составом папок и пользовательскими полями. */
export async function createContractProject(
  fx: ChatTestFixture<string>,
  actor: ChatUser,
  markByCode: ReadonlyMap<string, string>,
  params: {
    namePrefix: string;
    codePrefix: string;
    customFields: Record<string, unknown>;
    kits: readonly { tempId: string; treeNodeId: string; code: string; mark: string }[];
  },
): Promise<InjectRes> {
  const stageItem = await fx.prisma.dictionaryItem.findFirstOrThrow({
    where: { dictionary: { code: 'project-stage' }, code: 'А' },
  });
  const res = await fx.app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: authHeaders(actor),
    payload: {
      name: `${params.namePrefix}-${randomUUID().slice(0, 6)}`,
      typeId: E.contractProjectType,
      visibility: 'open',
      customFields: {
        [SYSTEM_FIELD_IDS.projectCode]: `${params.codePrefix}-${randomUUID().slice(0, 6)}`,
        ...params.customFields,
      },
      composition: { folders: buildContractFolders(markByCode, stageItem.id, params.kits) },
    },
  });
  return res;
}

/** Выполняет переход проекта по его отображаемому имени от лица указанного пользователя. */
export async function execProjectTransitionByName(
  fx: ChatTestFixture<string>,
  projectId: string,
  actor: ChatUser,
  name: string,
  body: Record<string, unknown> = {},
): Promise<InjectRes> {
  const trs = (
    await fx.app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/transitions`,
      headers: authHeaders(actor),
    })
  ).json() as { id: string; name: string }[];
  const tr = trs.find((t) => t.name === name)!;
  return fx.app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/transitions/${tr.id}`,
    headers: authHeaders(actor),
    payload: body,
  });
}

/** Переводит договор в статус «Проектирование» и ждёт создания ожидаемого числа работ комплектов. */
export async function moveContractToDesign(
  fx: ChatTestFixture<string>,
  projectId: string,
  actor: ChatUser,
  expectedTasks: number,
) {
  const res = await execProjectTransitionByName(fx, projectId, actor, 'В проектирование');
  if (res.statusCode !== 200)
    throw new Error(`Expected 200 on design transition, got ${res.statusCode}`);
  return waitForProjectTasks(fx, projectId, expectedTasks);
}

/** Ждёт появления ожидаемого количества задач в проекте после асинхронного срабатывания схемы. */
export async function waitForProjectTasks(
  fx: ChatTestFixture<string>,
  projectId: string,
  expectedCount: number,
  attempts = 20,
) {
  for (let i = 0; i < attempts; i += 1) {
    const tasks = await fx.prisma.task.findMany({ where: { projectId } });
    if (tasks.length >= expectedCount) return tasks;
    await new Promise((r) => setTimeout(r, 150));
  }
  return fx.prisma.task.findMany({ where: { projectId } });
}

/** Ждёт появления асинхронно созданной правилом задачи заданного типа в проекте. */
export async function waitForTaskOfType(
  fx: ChatTestFixture<string>,
  projectId: string,
  typeId: string,
  attempts = 20,
) {
  for (let i = 0; i < attempts; i += 1) {
    const found = await fx.prisma.task.findFirst({ where: { projectId, typeId } });
    if (found) return found;
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

/** Находит действие задачи по имени, проверяет `picks` и нажимает его со всеми получателями. */
export async function pressActionWithAllPicks(
  fx: ChatTestFixture<string>,
  taskId: string,
  actor: ChatUser,
  actionName: string,
): Promise<{
  picks: { value: string; defaultChecked?: boolean; assignee: { id: string } | null }[];
  res: InjectRes;
}> {
  const list = (
    await fx.app.inject({
      method: 'GET',
      url: `/api/v1/tasks/${taskId}/actions`,
      headers: authHeaders(actor),
    })
  ).json() as {
    id: string;
    name: string;
    stepInputs: {
      stepId: string;
      picks: { value: string; defaultChecked?: boolean; assignee: { id: string } | null }[];
    }[];
  }[];
  const action = list.find((a) => a.name === actionName)!;
  const input = action.stepInputs[0]!;
  const res = await fx.app.inject({
    method: 'POST',
    url: `/api/v1/tasks/${taskId}/actions/${action.id}/press`,
    headers: authHeaders(actor),
    payload: {
      form: {
        steps: {
          [input.stepId]: {
            picks: input.picks.map((p) => p.value),
            assignees: Object.fromEntries(input.picks.map((p) => [p.value, p.assignee!.id])),
          },
        },
      },
    },
  });
  return { picks: input.picks, res };
}
