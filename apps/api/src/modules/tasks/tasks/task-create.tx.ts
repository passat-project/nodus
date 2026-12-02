import { ErrorCode, TASK_EVENTS, type CreateTaskBody, type ProcessType } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import {
  numberingFailureException,
  type NumberIssue,
} from '../../custom-fields/ports/number-issue.port.js';
import type { ProjectActor, ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { CatalogStage } from '../../workflows/ports/process-catalog-reader.port.js';
import type { WorkflowEnginePort } from '../../workflows/ports/workflow-engine.port.js';
import type { ChecklistRepository } from '../checklist/checklist.repository.js';
import type { Placements } from '../personal/placements.js';
import type { PlacementsRepository } from '../personal/placements.repository.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { taskCreateData, taskCreatedPayload } from './task-create.mapper.js';
import type { participantRows } from './task-create.mapper.js';
import type { TaskCreatePolicy } from './task-create.policy.js';
import type { PersonalColumn, CreateStageRequest } from './task-create.stage.js';
import type { TasksRepository } from './tasks.repository.js';
import type { TaskCreateData, CreatedTaskRow } from './task-create.mapper.js';

/** Строки участников создания (роли — закрытый union маппера). */
export type ParticipantRows = ReturnType<typeof participantRows>;

/**
 * Ядро создания задачи в транзакции вызывающего (#436): ОДИН порядок для
 * всех дверей — обычное создание (`TasksService.create`) и шаг «Создать
 * задачи по шаблону» (`TaskStepCreator`). Вынесено из сервиса, чтобы шаг
 * шёл тем же путём (кастомные атрибуты, номера «при создании», локи проекта
 * и дерева, «Мой план», раунд сбора, событие `task.created`), а не копией.
 *
 * Всё, что проверяется ДО транзакции (доступ к типу, состав, место, стадия,
 * замки формы), готовит вызывающий; здесь — только запись и правила,
 * которым нужна свежесть под локом. Права нажавшего на проект/папку шаг не
 * проверяет (`assertProjectVisible: false`), но правила данных действуют:
 * узел принадлежит проекту, состав секретного проекта — участники задачи.
 */

/** Всё, что ядро создания получает от вызывающего (уже проверено до tx). */
export interface TaskCreatePlan {
  /** Автор записи: постановщик, актор событий и истории. */
  authorId: string;
  /** Актёр проверки видимости значений-ссылок: у шага — «система» без прав. */
  actor: ProjectActor;
  type: ProcessType;
  body: CreateTaskBody;
  assigneeId: string;
  participants: ParticipantRows;
  /** Держатели «Моего плана» (постановщик, ответственный, соисполнители). */
  holders: string[];
  fieldLocks: TaskCreateData['fieldLocks'];
  initial: CatalogStage;
  /** Запрошенная цель перехода создания (колонка/стадия); null — начальная. */
  requested: CreateStageRequest | null;
  targetIsInitial: boolean;
  personalColumn: PersonalColumn | null;
  /** Проверять видимость проекта актёру (дверь создания); шаг — от имени системы. */
  assertProjectVisible: boolean;
  /** Конфиденциальная задача (#463): поручение из конфиденциального письма. */
  confidential?: boolean;
}

/** Сотрудники модуля задач, которыми ядро создаёт запись. */
export interface TaskCreateDeps {
  repo: TasksRepository;
  checklist: ChecklistRepository;
  placements: Placements;
  placementsRepo: PlacementsRepository;
  registry: CustomFieldRegistry;
  numbers: NumberIssue;
  press: WorkflowPress;
  projects: ProjectReader;
  policy: TaskCreatePolicy;
  /**
   * Движок нужен только запрошенной цели перехода (дверь создания с канбана).
   * Шаг «Создать задачи по шаблону» его не передаёт — и не должен: движок
   * зависит от исполнителя шагов, а тот от создателя задач (#436) — цикл
   * провайдеров, который forwardRef модулей не разрывает.
   */
  engine?: WorkflowEnginePort;
  events: EventBus;
}

/** Создать задачу в переданной транзакции (см. порядок в шапке файла). */
export async function createTaskInTx(
  deps: TaskCreateDeps,
  tx: TransactionClient,
  plan: TaskCreatePlan,
): Promise<CreatedTaskRow> {
  const { body, type } = plan;
  const typeId = type.id;
  // Кастомные атрибуты (#431, Р5): умолчания области + ввод, проверка
  // ссылок портом реестра — до записи строки, в той же транзакции.
  // С #432 — только привязанные к типу задачи (Р8).
  const customFields = await deps.registry.prepareCreate(
    {
      input: body.customFields ?? {},
      authorId: plan.authorId,
      actor: plan.actor,
      target: { kind: 'process_type', id: typeId },
    },
    tx,
  );
  // Обязательные поля и правило «дата не раньше сегодня» (#437) — после
  // умолчаний: если сервер заполнил значение сам, «не хватает» его не считает (Р5).
  const mergedBody = { ...body, customFields };
  deps.policy.assertComplete(type, mergedBody);
  deps.policy.assertDatesNotInPast?.(type, mergedBody);
  // Счётчики «при создании» (#630): место записи и пустые вставки
  // проверяются ДО создания — отказ ничего не тратит; номера пишутся
  // в customFields после создания, той же транзакцией.
  const numberTarget = await taskNumberTarget(deps, tx, {
    typeId,
    nodeId: body.nodeId ?? null,
    projectId: body.projectId ?? null,
    parentId: body.parentId ?? null,
    customFields,
  });
  const numberPlan = await deps.numbers.planOnCreate(tx, numberTarget, {
    source: 'create',
    values: customFields,
    confirmEmpty: body.confirmEmptyNumberParts === true,
    actorId: plan.authorId,
  });
  if (!numberPlan.ok) throw numberingFailureException(numberPlan.failure);
  // Папка без проекта (#436): узел структуры принадлежит проекту, «задача в
  // папке без проекта» не существует. Та же проверка, что у двери создания
  // (`TasksService.create`), — шаг кнопки не обходит её своим путём.
  if (body.nodeId && !body.projectId) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'nodeId requires projectId', {
      nodeId: body.nodeId,
    });
  }
  // Узел проверен до транзакции; под advisory-локом структуры
  // перепроверяем — параллельное удаление узла не оставит висячий node_id.
  if (body.nodeId && body.projectId) {
    await deps.projects.lockNodeStructure(tx, body.projectId);
    await deps.projects.assertNodeAllowed(body.projectId, body.nodeId);
  }
  // Состав проекта перепроверяется под локом строки проекта (#541):
  // флип в секретный и создание задачи сериализуются, исполнитель не
  // родится вне состава секретного проекта.
  if (body.projectId) {
    await deps.projects.lockProject(tx, body.projectId);
    if (plan.assertProjectVisible) {
      await deps.projects.assertTaskProjectVisible(plan.actor, body.projectId);
    }
    await deps.projects.assertMembersAllowed(body.projectId, [
      plan.authorId,
      plan.assigneeId,
      ...plan.participants.map((p) => p.userId),
    ]);
  }
  const stageOrder = await deps.repo.stageKeyAt(tx, plan.initial.id, 0);
  const task = await deps.repo.create(
    taskCreateData(body, {
      typeId,
      workflowId: type.workflowId,
      initial: plan.initial,
      stageOrder,
      creatorId: plan.authorId,
      assigneeId: plan.assigneeId,
      participants: plan.participants,
      customFields,
      fieldLocks: plan.fieldLocks,
      confidential: plan.confidential,
    }),
    tx,
  );
  await deps.checklist.createInitial(tx, task.id, body.checklist ?? []);
  await deps.placements.sync(tx, task, plan.holders, plan.authorId);
  const numbers = await numberPlan.issue(tx, task.id);
  if (Object.keys(numbers).length > 0) {
    const withNumbers = { ...customFields, ...numbers };
    await deps.repo.updateFields(tx, task.id, { customFields: withNumbers as never });
  }
  let finalStage: { id: string; systemState: string; outcome: string | null } = plan.initial;
  if (!plan.targetIsInitial && plan.requested) {
    if (!deps.engine) {
      throw new Error('Task creation requests a stage, but the workflow engine is not provided');
    }
    const execution = await deps.engine.execute(tx, task.id, 'task', plan.actor, plan.requested, {
      confirmEmptyNumberParts: body.confirmEmptyNumberParts,
    });
    finalStage = execution.stage;
  }
  const wrongStage =
    (plan.requested && 'stageId' in plan.requested && finalStage.id !== plan.requested.stageId) ||
    (plan.personalColumn &&
      (plan.personalColumn.systemState !== finalStage.systemState ||
        (plan.personalColumn.outcome ?? null) !== (finalStage.outcome ?? null)));
  if (wrongStage) {
    throw new DomainException(ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED, 'Transition not allowed', {
      fromStageName: plan.initial.name,
    });
  }
  await deps.press.ensureForStage(tx, 'task', task.id, {
    notify: true,
    actorId: plan.authorId,
  });
  if (plan.personalColumn) {
    const sortOrder = await deps.placements.topKey(tx, plan.authorId, plan.personalColumn.id);
    await deps.placementsRepo.move(tx, {
      taskId: task.id,
      userId: plan.authorId,
      stageId: plan.personalColumn.id,
      sortOrder,
    });
  }
  await deps.events.emit(
    tx,
    TASK_EVENTS.CREATED,
    taskCreatedPayload(task, {
      creatorId: plan.authorId,
      assigneeId: plan.assigneeId,
      participants: plan.participants,
    }),
    { actorId: plan.authorId, aggregateType: 'task', aggregateId: task.id },
  );
  return task;
}

/**
 * Место счётчика новой/меняемой задачи (#630): папки снаружи, проект,
 * родитель, значения источников. Одна реализация на создание, смену типа
 * и шаг «Создать задачи по шаблону».
 */
export async function taskNumberTarget(
  deps: Pick<TaskCreateDeps, 'projects' | 'repo'>,
  tx: TransactionClient,
  input: {
    typeId: string;
    nodeId: string | null;
    projectId: string | null;
    parentId: string | null;
    customFields: Record<string, unknown>;
  },
): Promise<NumberTarget> {
  const [contexts, parent] = await Promise.all([
    deps.projects.numberContext(
      input.projectId ? [input.projectId] : [],
      input.nodeId ? [input.nodeId] : [],
      tx,
    ),
    input.parentId ? deps.repo.findWithParticipants(input.parentId, tx) : Promise.resolve(null),
  ]);
  const project = contexts.projects[0];
  const byId = new Map(contexts.nodes.map((node) => [node.id, node]));
  const chain: typeof contexts.nodes = [];
  let current = input.nodeId ? byId.get(input.nodeId) : undefined;
  while (current) {
    chain.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return {
    host: 'task',
    typeId: input.typeId,
    folders: chain.map((node) => ({ id: node.id, kindId: node.kindId })),
    projectId: project?.id ?? null,
    portfolioId: project?.portfolioId ?? null,
    projectTypeId: project?.typeId ?? null,
    parentTaskId: input.parentId,
    sources: {
      self: input.customFields,
      project: project?.values ?? null,
      parentTask: (parent?.customFields ?? null) as Record<string, unknown> | null,
      folders: chain.map((node) => ({ kindId: node.kindId, values: node.values })),
    },
  };
}
