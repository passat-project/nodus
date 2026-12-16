import {
  effectiveCreationForm,
  ErrorCode,
  isTitleHidden,
  TASK_EVENTS,
  type CreateTaskBody,
  type ProcessType,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { FormulaTitleEvaluator } from '../../custom-fields/ports/formula-title.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import {
  numberingFailureException,
  type NumberIssue,
} from '../../custom-fields/ports/number-issue.port.js';
import type { ProjectActor, ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { CatalogStage } from '../../workflows/ports/process-catalog-reader.port.js';
import type { WorkflowEnginePort } from '../../workflows/ports/workflow-engine.port.js';
import type { ChecklistRepository } from '../checklist/checklist.repository.js';
import type { TaskHoldersService } from '../holders/task-holders.service.js';
import {
  invalidateAllTaskDecidersCaches,
  type TaskDeciders,
} from '../access/task-deciders.service.js';
import type { WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { taskCreateData, taskCreatedPayload } from './task-create.mapper.js';
import type { participantRows } from './task-create.mapper.js';
import type { TaskCreatePolicy } from './task-create.policy.js';
import type { CreateStageRequest } from './task-create.stage.js';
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
  fieldLocks: TaskCreateData['fieldLocks'];
  initial: CatalogStage;
  /** Запрошенная цель перехода создания (колонка/стадия); null — начальная. */
  requested: CreateStageRequest | null;
  targetIsInitial: boolean;
  /** Проверять видимость проекта актёру (дверь создания); шаг — от имени системы. */
  assertProjectVisible: boolean;
  /** Конфиденциальная задача (#463): поручение из конфиденциального письма. */
  confidential?: boolean;
}

/** Сотрудники модуля задач, которыми ядро создаёт запись. */
export interface TaskCreateDeps {
  repo: TasksRepository;
  checklist: ChecklistRepository;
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
  /** Синхронный пересчёт проекции «Мои действия» в той же транзакции (#438). */
  holders?: TaskHoldersService;
  /** Решающие начального статуса (#1616): вычисление адресатов `action.decision` при создании. */
  deciders?: Pick<TaskDeciders, 'idsForStage'>;
  /** Серверное вычисление формулы названия при скрытом поле заголовка (#437). */
  titleEvaluator?: FormulaTitleEvaluator;
  /** Материализация формул привязки типа при создании задачи (BIZ-08). */
  formulas?: FormulaCells;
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
  // перепроверяем внутри `tx` — параллельное удаление узла не оставит висячий node_id,
  // а незакоммиченные папки текущей транзакции (создание проекта / состава) видны сразу.
  if (body.nodeId && body.projectId) {
    await deps.projects.lockNodeStructure(tx, body.projectId);
    await deps.projects.assertNodeAllowed(body.projectId, body.nodeId, tx);
  }
  // Состав проекта перепроверяется под локом строки проекта внутри `tx` (#541):
  // флип в секретный и создание задачи сериализуются, исполнитель не
  // родится вне состава секретного проекта, а новый проект виден внутри транзакции.
  if (body.projectId) {
    await deps.projects.lockProject(tx, body.projectId);
    if (plan.assertProjectVisible) {
      await deps.projects.assertTaskProjectVisible(plan.actor, body.projectId, tx);
    }
    await deps.projects.assertMembersAllowed(
      body.projectId,
      [plan.authorId, plan.assigneeId, ...plan.participants.map((p) => p.userId)],
      tx,
    );
  }
  // Запрет добавления подзадач к закрытой задаче перепроверяем под FOR UPDATE родителя
  // (защита от TOCTOU-гонки с закрытием родительской задачи, порядок: project → lockTree → task).
  if (body.parentId && typeof deps.repo.lock === 'function') {
    if (typeof deps.repo.lockTree === 'function') await deps.repo.lockTree(tx);
    await deps.repo.lock(tx, body.parentId);
    if (typeof deps.repo.findWithParticipants === 'function') {
      const parent = await deps.repo.findWithParticipants(body.parentId, tx);
      if (parent.systemState === 'closed') {
        throw new DomainException(
          ErrorCode.TASK_PARENT_CLOSED,
          'Parent task is closed',
          { parentId: body.parentId },
          409,
        );
      }
    }
  }
  const form = effectiveCreationForm(type.creationForm, type.category);
  // Для пользовательской двери (`assertProjectVisible === true`) или типа со скрытым
  // заголовком и формулой названия (`titleFormula`, #557) заголовок вычисляется сервером
  // поверх присланного/шаблонного `title`; для типа без формулы шаг сохраняет свой `title`.
  const needsAutoTitle =
    isTitleHidden(form) &&
    (plan.assertProjectVisible || Boolean(form.titleFormula) || body.title.trim().length === 0);
  const createBody = needsAutoTitle ? { ...body, title: type.name.slice(0, 200) } : body;
  const stageOrder = await deps.repo.stageKeyAt(tx, plan.initial.id, 0);
  const created = await deps.repo.create(
    taskCreateData(createBody, {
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
  await deps.checklist.createInitial(tx, created.id, body.checklist ?? []);
  const numbers = await numberPlan.issue(tx, created.id);
  let withNumbers: Record<string, unknown> =
    Object.keys(numbers).length > 0 ? { ...customFields, ...numbers } : { ...customFields };
  let fieldsUpdated = Object.keys(numbers).length > 0;
  if (fieldsUpdated) {
    // Записываем выданные номера до вычисления формул привязки, чтобы формулы их видели.
    await deps.repo.updateFields(tx, created.id, { customFields: withNumbers as never });
  }
  // BIZ-08: материализуем формулы привязки типа в `custom_fields` при создании задачи.
  if (deps.formulas?.computeBindingValues) {
    const bound = await deps.formulas.computeBindingValues(tx, 'task', created.id, {
      placeId: typeId,
    });
    if (bound.changedFields.length > 0) {
      withNumbers = { ...withNumbers };
      for (const fieldId of bound.changedFields) {
        const val = bound.values[fieldId];
        if (val !== null && val !== undefined) withNumbers[fieldId] = val;
        else delete withNumbers[fieldId];
      }
      fieldsUpdated = true;
    }
  }
  let resolvedTitle = created.title;
  if (needsAutoTitle) {
    // Скрытое название (#437): вычисляем формулу уже после сохранения полей и
    // выдачи системного/кастомных номеров; при пустоте/ошибке — «Тип №номер».
    const evaluated =
      form.titleFormula && deps.titleEvaluator
        ? await deps.titleEvaluator.evaluateTitle(
            {
              ast: form.titleFormula,
              hostKind: 'task',
              hostData: {
                kind: 'task',
                id: created.id,
                values: withNumbers as typeof customFields,
                system: {
                  title: type.name,
                  number: created.number,
                  deadline: created.deadline?.toISOString() ?? null,
                  createdAt: created.createdAt.toISOString(),
                  stage: plan.initial.name,
                  assignee: plan.assigneeId,
                  creator: plan.authorId,
                },
                projectId: created.projectId,
                parentId: created.parentId,
                nodeId: created.nodeId,
                placeId: typeId,
                confidential: created.confidential,
              },
              actor: plan.actor,
            },
            tx,
          )
        : null;
    resolvedTitle = (evaluated ?? `${type.name} №${created.number}`).slice(0, 200);
  }
  if (fieldsUpdated || needsAutoTitle) {
    await deps.repo.updateFields(tx, created.id, {
      ...(fieldsUpdated ? { customFields: withNumbers as never } : {}),
      ...(needsAutoTitle ? { title: resolvedTitle } : {}),
    });
  }
  const task: CreatedTaskRow = needsAutoTitle ? { ...created, title: resolvedTitle } : created;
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
    plan.requested && 'stageId' in plan.requested && finalStage.id !== plan.requested.stageId;
  if (wrongStage) {
    throw new DomainException(ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED, 'Transition not allowed', {
      fromStageName: plan.initial.name,
    });
  }
  await deps.press.ensureForStage(tx, 'task', task.id, {
    notify: true,
    actorId: plan.authorId,
  });
  // Синхронное наполнение проекции «Мои действия» (#438): следующий GET
  // счётчика и доски сразу видит созданную задачу без гонки с outbox.
  if (deps.holders) await deps.holders.recompute(tx, task.id);
  // Решающие начального статуса (#1616): если задача осталась в начальной стадии
  // (не уехала переходом `engine.execute`, который сам шлёт `task.stage_changed`),
  // вычисляем внешних решающих для уведомления `action.decision` и WS-доставки.
  const deciderIds =
    plan.targetIsInitial && deps.deciders
      ? (
          await deps.deciders.idsForStage(
            tx,
            {
              id: task.id,
              workflowId: task.workflowId,
              stageId: plan.initial.id,
              systemState: plan.initial.systemState,
              creatorId: plan.authorId,
              assigneeId: plan.assigneeId,
              projectId: task.projectId,
              confidential: task.confidential,
              customFields: (task.customFields ?? {}) as Record<string, unknown>,
            },
            { id: plan.initial.id, systemState: plan.initial.systemState },
          )
        ).slice(0, 200)
      : [];
  // Новая задача может сразу появиться у решающих — сбрасываем TTL-кэш решающих (#1616).
  if (deciderIds.length > 0) invalidateAllTaskDecidersCaches(deciderIds);
  const parentAudience =
    task.parentId && typeof deps.repo.parentAudienceIds === 'function'
      ? await deps.repo.parentAudienceIds(tx, task.parentId)
      : [];
  await deps.events.emit(
    tx,
    TASK_EVENTS.CREATED,
    {
      ...taskCreatedPayload(task, {
        creatorId: plan.authorId,
        assigneeId: plan.assigneeId,
        participants: plan.participants,
      }),
      ...(deciderIds.length > 0 ? { deciderIds } : {}),
      ...(parentAudience.length > 0 ? { parentAudience } : {}),
    },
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
