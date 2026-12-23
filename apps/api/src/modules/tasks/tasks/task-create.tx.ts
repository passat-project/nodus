import {
  effectiveCreationForm,
  ErrorCode,
  isPreOpenBranchCondition,
  isTitleHidden,
  TASK_EVENTS,
  type CreateTaskBody,
  type CreationForm,
  type ProcessType,
  type WorkflowStartBranch,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import {
  NIL_SYNTHETIC_HOST_ID,
  selectMatchingStartBranch,
} from '../../../core/workflows/start-branch-select.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import type { FormulaTitleEvaluator } from '../../custom-fields/ports/formula-title.port.js';
import { taskNumberTarget } from './task-number-target.js';
export { taskNumberTarget } from './task-number-target.js';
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
import { assertInitialStageReadOnlyFields } from './task-field-locks.guard.js';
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
  /** Актёр для оценки `current_user` в ветках старта (`undefined` в фоновом правиле `rule`, #1808 Р8). */
  branchActor?: ProjectActor;
  type: ProcessType;
  body: CreateTaskBody;
  /** Исходное тело запроса клиента до `withPresets` (для `assertInitialStageReadOnlyFields`, #1808 Р8). */
  rawInput?: CreateTaskBody;
  /** Активная форма создания (из pre-open ветки старта или базовая, #1808 Р8). */
  activeForm?: CreationForm;
  /** Pre-open ветка старта, выбранная до `withPresets` (Фаза A, #1808 Р8). */
  preBranch?: WorkflowStartBranch | null;
  /** Живые стадии маршрута для выбора целевой стадии ветки старта в Фазе B (#1808 Р8). */
  workflowStages?: readonly CatalogStage[];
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
  /** Материализация формул привязки типа при создании задачи (BIZ-08) и расчёт веток старта (#1808). */
  formulas?: FormulaCells;
  /** Логгер предупреждений при сбое вычисления формулы ветки старта (#1808 Р8). */
  logger?: { warn: (obj: Record<string, unknown>, msg: string) => void };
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
  // Обязательные поля и правило «дата не раньше сегодня» (#437, #1808) — после
  // умолчаний по активной форме создания (ветки или базовой): если сервер
  // заполнил значение сам, «не хватает» его не считает (Р5).
  const activeForm = plan.activeForm ?? effectiveCreationForm(type.creationForm, type.category);
  const mergedBody = { ...body, customFields };
  deps.policy.assertComplete(type, mergedBody, activeForm);
  deps.policy.assertDatesNotInPast?.(type, mergedBody, undefined, undefined, activeForm);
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
  // Фаза B выбора ветки старта (#1808 Р8): если у маршрута есть ветки с
  // условиями по полям самой создаваемой задачи (`!isPreOpenBranchCondition`),
  // прогоняем полный список веток поверх `customFields` и всех полей тела.
  const now = new Date();
  const preBranch = plan.preBranch ?? null;
  const startBranches = type.startBranches ?? [];
  const hasSelfBranches = startBranches.some(
    (branch) => !isPreOpenBranchCondition(branch.condition),
  );
  const branchActor = 'branchActor' in plan ? plan.branchActor : plan.actor;
  let finalBranch: WorkflowStartBranch | null = preBranch;
  if (hasSelfBranches && deps.formulas?.evaluateBatch) {
    const outcomes = await deps.formulas.evaluateBatch(
      'task',
      NIL_SYNTHETIC_HOST_ID,
      startBranches.map((branch) => branch.condition),
      {
        actor: branchActor,
        trustHost: true,
        tx,
        hostData: {
          kind: 'task',
          id: NIL_SYNTHETIC_HOST_ID,
          values: customFields,
          system: {
            title: body.title,
            number: null,
            deadline: body.deadline ?? null,
            createdAt: now.toISOString(),
            stage: null,
            assignee: plan.assigneeId,
            creator: plan.authorId,
          },
          projectId: body.projectId ?? null,
          parentId: body.parentId ?? null,
          nodeId: body.nodeId ?? null,
          placeId: typeId,
          confidential: Boolean(plan.confidential),
        },
      },
    );
    finalBranch = selectMatchingStartBranch(startBranches, outcomes, {
      workflowId: type.workflowId,
      logger: deps.logger,
    });
  }
  const matchedStage = finalBranch
    ? (plan.workflowStages?.find((stage) => stage.id === finalBranch.toStageId) ?? null)
    : null;
  const startStage = matchedStage ?? plan.initial;
  // Условная ветка имеет приоритет над `body.stageId` (например, с колонки канбана, #1808 Р8).
  const targetIsInitial = matchedStage ? true : plan.targetIsInitial;
  const requested = matchedStage ? null : plan.requested;
  // В пользовательской двери проверяем `readOnlyFields` именно выбранного стартового статуса (#1808 Р8).
  if (plan.assertProjectVisible) {
    assertInitialStageReadOnlyFields(startStage.readOnlyFields, plan.rawInput ?? body, activeForm);
  }
  // Пиннинг ветки (#1808 Р6): если форма была `custom` от `preBranch`, закрепляем её,
  // чтобы последующие `PATCH` держали правила той же формы.
  const creationBranchId =
    preBranch?.formMode === 'custom' ? preBranch.id : (finalBranch?.id ?? null);
  const completedAt = startStage.systemState === 'closed' ? now : null;
  const resultIssuedAt = startStage.resultIssued ? now : null;

  // Для пользовательской двери (`assertProjectVisible === true`) или типа со скрытым
  // заголовком и формулой названия (`titleFormula`, #557) заголовок вычисляется сервером
  // поверх присланного/шаблонного `title`; для типа без формулы шаг сохраняет свой `title`.
  const needsAutoTitle =
    isTitleHidden(activeForm) &&
    (plan.assertProjectVisible ||
      Boolean(activeForm.titleFormula) ||
      body.title.trim().length === 0);
  const createBody = needsAutoTitle ? { ...body, title: type.name.slice(0, 200) } : body;
  const stageOrder = await deps.repo.stageKeyAt(tx, startStage.id, 0);
  const created = await deps.repo.create(
    taskCreateData(createBody, {
      typeId,
      workflowId: type.workflowId,
      initial: startStage,
      stageOrder,
      creatorId: plan.authorId,
      assigneeId: plan.assigneeId,
      participants: plan.participants,
      customFields,
      fieldLocks: plan.fieldLocks,
      confidential: plan.confidential,
      creationBranchId,
      completedAt,
      resultIssuedAt,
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
    // Скрытое название (#437, #1808): вычисляем формулу активной формы уже после
    // сохранения полей и выдачи системного/кастомных номеров; при пустоте/ошибке — «Тип №номер».
    const evaluated =
      activeForm.titleFormula && deps.titleEvaluator
        ? await deps.titleEvaluator.evaluateTitle(
            {
              ast: activeForm.titleFormula,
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
                  stage: startStage.name,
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
  const task: CreatedTaskRow = {
    ...created,
    ...(fieldsUpdated ? { customFields: withNumbers as never } : {}),
    ...(needsAutoTitle ? { title: resolvedTitle } : {}),
  };
  let finalStage: { id: string; systemState: string; outcome: string | null } = startStage;
  if (!targetIsInitial && requested) {
    if (!deps.engine) {
      throw new Error('Task creation requests a stage, but the workflow engine is not provided');
    }
    const execution = await deps.engine.execute(tx, task.id, 'task', plan.actor, requested, {
      confirmEmptyNumberParts: body.confirmEmptyNumberParts,
    });
    finalStage = execution.stage;
  }
  const wrongStage = requested && 'stageId' in requested && finalStage.id !== requested.stageId;
  if (wrongStage) {
    throw new DomainException(ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED, 'Transition not allowed', {
      fromStageName: startStage.name,
    });
  }
  // Для закрытого стартового статуса (`closed`, #1808 Р8) раунд сбора не стартуем и решающих нет.
  if (finalStage.systemState !== 'closed') {
    await deps.press.ensureForStage(tx, 'task', task.id, {
      notify: true,
      actorId: plan.authorId,
    });
  }
  // Синхронное наполнение проекции «Мои действия» (#438): следующий GET
  // счётчика и доски сразу видит созданную задачу без гонки с outbox.
  const holdersDiff = deps.holders ? await deps.holders.recompute(tx, task.id) : null;
  // Решающие стартового статуса (#1616, #1808): если задача осталась в стартовой
  // стадии (`open`/`done`, не `closed` и не уехала переходом `engine.execute`),
  // вычисляем внешних решающих (`action.decision`) и ролевых держателей кнопок (`task.stage_action`).
  const deciderIds =
    targetIsInitial && finalStage.systemState !== 'closed' && deps.deciders
      ? (
          await deps.deciders.idsForStage(
            tx,
            {
              id: task.id,
              workflowId: task.workflowId,
              stageId: startStage.id,
              systemState: startStage.systemState,
              creatorId: plan.authorId,
              assigneeId: plan.assigneeId,
              projectId: task.projectId,
              confidential: task.confidential,
              customFields: (task.customFields ?? {}) as Record<string, unknown>,
            },
            { id: startStage.id, systemState: startStage.systemState },
          )
        ).slice(0, 200)
      : [];
  const deciderSet = new Set(deciderIds);
  const roleActionUserIds =
    targetIsInitial && finalStage.systemState !== 'closed' && holdersDiff
      ? holdersDiff.added.filter((uid) => !deciderSet.has(uid)).slice(0, 200)
      : [];
  // Новая задача может сразу появиться у решающих — post-commit сброс TTL-кэша (#1616).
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
      ...(roleActionUserIds.length > 0 ? { roleActionUserIds } : {}),
      ...(parentAudience.length > 0 ? { parentAudience } : {}),
    },
    { actorId: plan.authorId, aggregateType: 'task', aggregateId: task.id },
  );
  return task;
}
