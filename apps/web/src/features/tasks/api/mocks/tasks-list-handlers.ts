import type { TaskListItem, TaskStage } from '@nodus/contracts';
import { ErrorCode, createTaskBodySchema, isOpenState } from '@nodus/contracts';

import { http, HttpResponse } from 'msw';

import {
  demoPersonalStages,
  demoSubtasks,
  demoTasks,
  detailsExtra,
  firstPersonalStageOfState,
  globalStageForPersonal,
} from '../../../../shared/mocks/data/tasks.js';
import { demoProjects } from '../../../../shared/mocks/data/project-views.js';
import { findDemoNodeRow } from '../../../../shared/mocks/data/project-nodes.js';
import {
  placeOfNewTask,
  planOnCreate,
  stripCounterValues,
} from '../../../../shared/mocks/data/numbering-create.js';
import { numberingFailureResponse } from '../../../../shared/custom-fields/mocks/numbering-responses.js';
import { demoStages } from '../../../../shared/mocks/data/task-stages.js';
import { demoProcessTypes, demoWorkflowDetails } from '../../../../shared/mocks/data/workflows.js';
import type { WorkflowDetail } from '@nodus/contracts';
import { userRef } from '../../../../shared/mocks/data/users.js';
import { demoCustomFieldDefinitions } from '../../../../shared/mocks/data/custom-fields.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { taskWithFormulas } from '../../../../shared/custom-fields/formula/formula-dto.js';
import { taskRowValue } from '../../../../shared/views/list-ext/list-field-values.js';
import {
  applyMockExt,
  parseMockExt,
} from '../../../../shared/views/list-ext/mocks/mock-list-ext.js';
import { prepareCreateBody, resolveCreateType } from './task-create-policy.js';
import { creationFormOf } from '../../../../shared/mocks/data/process-types-store.js';
import { addTaskLocks } from '../../../../shared/mocks/data/task-locks.js';

function notFound(message: string) {
  return HttpResponse.json({ code: ErrorCode.NOT_FOUND, message }, { status: 404 });
}

/** workflowId живого типа (архивный каталог стадий не отдаёт). */
function workflowIdOfType(typeId: string): string | null {
  return demoProcessTypes.find((t) => t.id === typeId && !t.archivedAt)?.workflowId ?? null;
}
function typeNameOf(typeId: string): string | undefined {
  return demoProcessTypes.find((t) => t.id === typeId)?.name;
}
const archivedTypeIds = new Set(
  demoProcessTypes.filter((t) => t.archivedAt).map((t) => t.workflowId),
);

/** Мок-приближение к `TasksService.create`: API создаёт задачу в начальной
 *  стадии и в той же транзакции проводит переход в стадию колонки с проверкой
 *  условий и гейтов (#402); мок ставит стадию напрямую, без движка. */
function initialStageFor(stageId: string | undefined, column: TaskStage | undefined) {
  const starts = demoStages.filter((s) => isOpenState(s.systemState));
  const initial = starts[0];
  if (stageId) return starts.find((s) => s.id === stageId);
  if (column && isOpenState(column.systemState)) {
    return globalStageForPersonal(column, starts);
  }
  return initial;
}

/**
 * Фильтр демо-задач по режиму, роли и проекту (#438): используется и в
 * `GET /api/v1/tasks`, и в `GET /api/v1/tasks/stages`, чтобы списки задач и
 * счётчики колонок не расходились в моках.
 */
function filterDemoTasksByScope(
  tasks: readonly TaskListItem[],
  params: {
    mode: string | null;
    role: string | null;
    projectId: string | null;
    actorId: string;
  },
): TaskListItem[] {
  // Пресет «Ждут моего решения» (#433): в демо-мире источников решающих
  // нет — честный пустой список, чтобы не показывать чужие задачи.
  if (params.role === 'decider') return [];
  let filtered = [...tasks];
  if (params.mode === 'my_actions') {
    filtered = filtered.filter(
      (t) => t.stage.systemState !== 'closed' && t.assignee?.id === params.actorId,
    );
  } else if (params.mode === 'all_mine' && !params.role) {
    filtered = filtered.filter(
      (t) =>
        t.assignee?.id === params.actorId ||
        t.creator.id === params.actorId ||
        t.participants.some((p) => p.id === params.actorId) ||
        Boolean(detailsExtra[t.id]?.observers.some((o) => o.id === params.actorId)),
    );
  }
  if (params.projectId) {
    filtered = filtered.filter((t) => t.project?.id === params.projectId);
  }
  if (params.role === 'assignee') {
    filtered = filtered.filter((t) => t.assignee?.id === params.actorId);
  } else if (params.role === 'creator') {
    filtered = filtered.filter((t) => t.creator.id === params.actorId);
  } else if (params.role === 'coexecutor') {
    filtered = filtered.filter((t) => t.participants.some((p) => p.id === params.actorId));
  } else if (params.role === 'observer') {
    filtered = filtered.filter((t) =>
      detailsExtra[t.id]?.observers.some((o) => o.id === params.actorId),
    );
  }
  return filtered;
}

/** Журнал/фиды колонок, счётчики, каталог стадий и создание задачи. */
export const tasksListHandlers = [
  http.get('/api/v1/tasks/counters', () => {
    const actor = getMockActor();
    const actionRequired = demoTasks.filter(
      (t) => t.stage.systemState !== 'closed' && t.assignee?.id === actor.id,
    ).length;
    return HttpResponse.json({ actionRequired });
  }),

  http.get('/api/v1/tasks', ({ request }) => {
    const url = new URL(request.url);
    const stageId = url.searchParams.get('stageId');
    const stageIdsRaw = url.searchParams.get('stageIds');
    const stageIds = stageIdsRaw
      ? stageIdsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
    const mode = url.searchParams.get('mode');
    const projectId = url.searchParams.get('projectId');
    const assigneeId = url.searchParams.get('assigneeId');
    const typeId = url.searchParams.get('typeId');
    const search = url.searchParams.get('search')?.trim().toLowerCase() ?? '';
    const role = url.searchParams.get('role');
    const cursor = url.searchParams.get('cursor');
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 50) || 50, 100);
    const actor = getMockActor();
    let filtered = filterDemoTasksByScope(demoTasks, {
      mode,
      role,
      projectId,
      actorId: actor.id,
    });
    if (stageId) {
      filtered = filtered.filter((t) => t.stage.id === stageId);
    } else if (stageIds && stageIds.length > 0) {
      const set = new Set(stageIds);
      filtered = filtered.filter((t) => set.has(t.stage.id));
    }
    if (typeId) {
      filtered = filtered.filter((t) => t.type.id === typeId);
    }
    if (assigneeId) {
      filtered = filtered.filter((t) => t.assignee?.id === assigneeId);
    }
    if (search) {
      filtered = filtered.filter(
        (t) => t.title.toLowerCase().includes(search) || String(t.number).includes(search),
      );
    }
    // Расширение списка (#435): предикаты/сортировка/группировка/итоги —
    // движок-зеркало серверного конвейера на демо-данных.
    const ext = parseMockExt(url);
    const hasExt =
      ext.filter.length > 0 ||
      ext.sort.length > 0 ||
      ext.group !== undefined ||
      ext.totals.length > 0;
    const extResult = hasExt
      ? applyMockExt({
          rows: filtered,
          ...ext,
          entity: 'task',
          valueOf: taskRowValue,
          definitions: demoCustomFieldDefinitions,
        })
      : null;
    const ordered = extResult ? extResult.items : filtered;
    const start = cursor ? Number(cursor) || 0 : 0;
    // Формулы типа (#632) считаются на чтении: DTO клонируется, хранимые
    // демо-задачи не мутируются.
    const items = ordered.slice(start, start + limit).map(taskWithFormulas);
    const next = start + limit < ordered.length ? String(start + limit) : null;
    return HttpResponse.json({
      items,
      nextCursor: next,
      ...(extResult?.groups ? { groups: extResult.groups } : {}),
      ...(extResult?.totals ? { totals: extResult.totals } : {}),
    });
  }),

  // Межтиповой каталог стадий (#378, #438): без typeId — статусы всех живых типов
  // с полями typeId/typeName; с typeId — статусы одного типа; счётчики уважают mode/role/projectId.
  http.get('/api/v1/tasks/stages', ({ request }) => {
    const searchParams = new URL(request.url).searchParams;
    const typeId = searchParams.get('typeId');
    const mode = searchParams.get('mode');
    const role = searchParams.get('role');
    const projectId = searchParams.get('projectId');
    const actor = getMockActor();
    const scopedTasks = filterDemoTasksByScope(demoTasks, {
      mode,
      role,
      projectId,
      actorId: actor.id,
    });
    const sources = typeId
      ? [demoWorkflowDetails[workflowIdOfType(typeId) ?? '']]
      : Object.values(demoWorkflowDetails).filter((d) => !archivedTypeIds.has(d.id));
    const stages = (sources.filter(Boolean) as WorkflowDetail[]).flatMap((detail) =>
      detail.document.stages.map((s) => ({
        id: s.id,
        name: s.name,
        order: s.sortOrder,
        systemState: s.systemState,
        color: s.color,
        outcome: s.outcome,
        typeId: detail.typeIds[0],
        typeName: typeNameOf(detail.typeIds[0] ?? ''),
      })),
    );
    return HttpResponse.json(
      stages.map((s) => ({
        ...s,
        count: scopedTasks.filter((t) => t.stage.id === s.id).length,
        overdueCount: scopedTasks.filter(
          (t) =>
            t.stage.id === s.id &&
            t.deadline !== null &&
            new Date(t.deadline) < new Date() &&
            isOpenState(s.systemState),
        ).length,
      })),
    );
  }),

  /** Быстрое создание задачи из колонки доски (плюсик в шапке): личная
   *  колонка «Моего плана» — глобальная стадия подставляется по состоянию
   *  колонки; глобальная стадия (проектная доска) — как есть, личное
   *  размещение не создаётся (появится при первом DnD «Моего плана»).
   *  С #432 честно учитывает тип, приоритет, участников, план, родителя,
   *  источник и скрытые значения формы; политика — `task-create-policy`. */
  http.post('/api/v1/tasks', async ({ request }) => {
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
      return HttpResponse.json(
        { code, message: code, ...(details ? { details } : {}) },
        { status },
      );
    }
    const type = typeResult.value;
    // Политика создания: пресеты, умолчания привязанных, обязательные поля.
    const policy = prepareCreateBody(type, parsed.data);
    if (!policy.ok) {
      const { status, code, details } = policy.error;
      return HttpResponse.json(
        { code, message: code, ...(details ? { details } : {}) },
        { status },
      );
    }
    const body = policy.value;
    const project = body.projectId ? demoProjects.find((p) => p.id === body.projectId) : undefined;
    const personalColumn = body.personalStageId
      ? demoPersonalStages.find((s) => s.id === body.personalStageId)
      : undefined;
    if (body.personalStageId && !personalColumn) return notFound('Stage not found');
    const stage = initialStageFor(body.stageId, personalColumn);
    if (!stage) return notFound('Stage not found');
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
    const task: TaskListItem = {
      id: taskId,
      number: Math.max(...demoTasks.map((t) => t.number)) + 1,
      title: body.title,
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
    // Замки окна создания (#496, Р4): из формы типа, включая скрытые слоты.
    addTaskLocks(task.id, creationFormOf(type).locks ?? [], {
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
  }),
];

/** Подзадача по id (дети живут в demoSubtasks). */
function findSubtask(id: string): TaskListItem | undefined {
  return Object.values(demoSubtasks)
    .flat()
    .find((t) => t.id === id);
}
