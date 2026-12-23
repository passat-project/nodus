import type { TaskListItem, TaskStage, WorkflowStartBranch } from '@nodus/contracts';
import { ErrorCode, createTaskBodySchema, isPreOpenBranchCondition } from '@nodus/contracts';
import { HttpResponse } from 'msw';

import {
  demoCreationResolver,
  matchDemoStartBranch,
} from '../../../../shared/custom-fields/formula/formula-creation-resolver.js';
import { numberingFailureResponse } from '../../../../shared/custom-fields/mocks/numbering-responses.js';
import {
  placeOfNewTask,
  planOnCreate,
  stripCounterValues,
} from '../../../../shared/mocks/data/numbering-create.js';
import {
  creationFormOf,
  startBranchesOf,
  taskCreationBranches,
} from '../../../../shared/mocks/data/process-types-store.js';
import { findDemoNodeRow } from '../../../../shared/mocks/data/project-nodes.js';
import { demoProjects } from '../../../../shared/mocks/data/project-views.js';
import { addTaskLocks } from '../../../../shared/mocks/data/task-locks.js';
import {
  demoPersonalStages,
  demoTasks,
  detailsExtra,
  firstPersonalStageOfState,
} from '../../../../shared/mocks/data/tasks.js';
import { userRef } from '../../../../shared/mocks/data/users.js';
import { mockWorkflows } from '../../../../shared/mocks/data/workflows-store.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { prepareCreateBody, resolveCreateType } from './task-create-policy.js';
import { findSubtask, initialStageFor, taskMockNotFound } from './tasks-list-scope.js';

/**
 * Обработчик `POST /api/v1/tasks` для MSW-моков (#432, #630, #1808):
 * валидация тела, подбор ветки старта (фазы A/B), политика создания,
 * выдача счётчиков и сохранение задачи в демо-список.
 */
export async function handleCreateDemoTask(request: Request) {
  const parsed = createTaskBodySchema.safeParse(await request.json());
  if (!parsed.success)
    return HttpResponse.json(
      { code: ErrorCode.VALIDATION_FAILED, message: 'Invalid body' },
      { status: 422 },
    );
  // Тип и доступ к нему (Р6): 404 — неизвестный/архивный, 403 — закрыт.
  const typeResult = resolveCreateType(parsed.data.typeId);
  if (!typeResult.ok) {
    const { status, code, details } = typeResult.error;
    return HttpResponse.json({ code, message: code, ...(details ? { details } : {}) }, { status });
  }
  const type = typeResult.value;
  const workflow = mockWorkflows.get(type.workflowId);
  const branches = startBranchesOf(type);
  // Фаза A (#1808 Р8): pre-open ветка определяет активную форму создания до валидации полей.
  let preBranch: WorkflowStartBranch | null = null;
  if (branches.length > 0) {
    const preResolver = demoCreationResolver({
      hostKind: 'task',
      projectId: parsed.data.projectId ?? null,
      nodeId: parsed.data.nodeId ?? null,
      parentId: parsed.data.parentId ?? null,
    });
    if (preResolver) {
      preBranch = matchDemoStartBranch(branches, preResolver, { preOpenOnly: true });
    }
  }
  const activeForm =
    preBranch?.formMode === 'custom' && preBranch.form ? preBranch.form : creationFormOf(type);
  // Политика создания: пресеты, умолчания привязанных, обязательные поля активной формы.
  const policy = prepareCreateBody(type, parsed.data, activeForm);
  if (!policy.ok) {
    const { status, code, details } = policy.error;
    return HttpResponse.json({ code, message: code, ...(details ? { details } : {}) }, { status });
  }
  const body = policy.value;
  const project = body.projectId ? demoProjects.find((p) => p.id === body.projectId) : undefined;
  const personalColumn = body.personalStageId
    ? demoPersonalStages.find((s) => s.id === body.personalStageId)
    : undefined;
  if (body.personalStageId && !personalColumn) return taskMockNotFound('Stage not found');
  const actorId = getMockActor().id;
  // Ответственный: явный (пресет формы важнее — он уже в теле) или постановщик.
  const assignee = body.assigneeId ? userRef(body.assigneeId) : userRef(actorId);
  const participants = [
    ...(body.coexecutorIds ?? []).map((id) => userRef(id)),
    ...(body.observerIds ?? []).map((id) => userRef(id)),
  ].filter((ref) => ref.id !== assignee.id);
  const parent = body.parentId
    ? (demoTasks.find((t) => t.id === body.parentId) ?? findSubtask(body.parentId))
    : undefined;
  // Узел структуры (#467): должен существовать и принадлежать проекту.
  let nodeId: string | null = null;
  if (body.nodeId) {
    const node = findDemoNodeRow(body.nodeId);
    if (!node || node.projectId !== (body.projectId ?? null)) {
      return HttpResponse.json(
        { code: ErrorCode.PROJECT_NODE_INVALID, message: 'Node does not belong to project' },
        { status: 422 },
      );
    }
    nodeId = node.id;
  }
  // Фаза B (#1808 Р8): финальный выбор ветки старта с учётом заполненных полей (`self`).
  let finalBranch = preBranch;
  if (branches.length > 0 && branches.some((b) => !isPreOpenBranchCondition(b.condition))) {
    const fullResolver = demoCreationResolver({
      hostKind: 'task',
      projectId: body.projectId ?? null,
      nodeId,
      parentId: parent?.id ?? null,
      customFields: body.customFields ?? {},
      system: {
        title: body.title,
        deadline: body.deadline ?? null,
        assignee: assignee.id,
        creator: actorId,
      },
    });
    if (fullResolver) {
      finalBranch = matchDemoStartBranch(branches, fullResolver);
    }
  }
  const stageFromWorkflow = (stageId: string): TaskStage | undefined => {
    const found = workflow?.document.stages.find((s) => s.id === stageId);
    if (!found) return undefined;
    return {
      id: found.id,
      name: found.name,
      order: found.sortOrder,
      systemState: found.systemState,
      color: found.color,
      outcome: found.outcome,
    };
  };
  const stage = finalBranch
    ? stageFromWorkflow(finalBranch.toStageId)
    : !body.stageId && !personalColumn && workflow
      ? (() => {
          const init = workflow.document.stages.find((s) => s.isInitial);
          return init ? stageFromWorkflow(init.id) : initialStageFor(body.stageId, personalColumn);
        })()
      : initialStageFor(body.stageId, personalColumn);
  if (!stage) return taskMockNotFound('Stage not found');
  // Колонка — та, куда кликнули, если её состояние совпало со стадией
  // (закрытая колонка — задача встаёт в первую колонку начального
  // состояния, как placements.sync API).
  const personalStageId = personalColumn
    ? personalColumn.systemState === stage.systemState
      ? personalColumn.id
      : firstPersonalStageOfState(demoPersonalStages, stage.systemState).id
    : null;
  const checklist = (body.checklist ?? []).map((text) => ({
    id: crypto.randomUUID(),
    text,
    done: false,
  }));
  // Счётчики «при создании» (#630, модель v3): номер из тела молча
  // отбрасывается (выдаёт процесс); значения условий и пустые поля в
  // номере — ДО создания: нет места — 409, пустое поле без подтверждения
  // — 409 NUMBER_SEGMENT_EMPTY; задача не создаётся, номера не тратятся.
  const values = stripCounterValues(body.customFields ?? {});
  const numbering = planOnCreate(
    placeOfNewTask({
      nodeId,
      projectId: project?.id ?? null,
      parentId: parent?.id ?? null,
      typeId: type.id,
      values,
      parentValues: parent?.customFields,
    }),
    values,
    { source: 'create', confirmEmpty: body.confirmEmptyNumberParts === true },
  );
  if (!numbering.ok) return numberingFailureResponse(numbering.failure);
  const taskId = crypto.randomUUID();
  const numbered = { ...values, ...numbering.issue(taskId) };
  const nextNumber = Math.max(...demoTasks.map((t) => t.number)) + 1;
  const task: TaskListItem = {
    id: taskId,
    number: nextNumber,
    title: body.title.trim() || `${type.name} №${nextNumber}`,
    type: {
      id: type.id,
      code: type.code,
      name: type.name,
      category: type.category,
      icon: type.icon,
      color: type.color,
    },
    stage,
    personalStageId,
    customFields: numbered as TaskListItem['customFields'],
    priority: body.priority ?? 'normal',
    deadline: body.deadline ?? null,
    creator: userRef(actorId),
    assignee,
    participants,
    project: project
      ? { id: project.id, code: project.code, name: project.name, color: project.color }
      : null,
    parentId: parent?.id ?? null,
    nodeId,
    spentMinutes: 0,
    plannedMinutes: body.plannedMinutes ?? null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: checklist.length,
    source: body.sourceMessageId ? 'chat_message' : 'manual',
    updatedAt: new Date().toISOString(),
  };
  demoTasks.push(task);
  // Пиннинг ветки рождения задачи (#1808 Р6) для `GET /tasks/:id` (`layout`) и `PATCH`.
  const creationBranchId =
    preBranch?.formMode === 'custom' ? preBranch.id : (finalBranch?.id ?? null);
  taskCreationBranches.set(task.id, creationBranchId);
  // Замки окна создания (#496, Р4): из активной формы ветки или основной формы.
  addTaskLocks(task.id, activeForm.locks ?? [], {
    lockedAt: task.updatedAt,
    lockedBy: actorId,
    source: { kind: 'creation' },
  });
  // Деталь (описание/чек-лист/наблюдатели/план) — карточка видит их сразу.
  detailsExtra[task.id] = {
    description: body.description?.trim() ?? '',
    observers: (body.observerIds ?? []).map((id) => userRef(id)),
    checklist,
    plannedMinutes: body.plannedMinutes ?? null,
    createdAt: task.updatedAt,
  };
  return HttpResponse.json(task, { status: 201 });
}
