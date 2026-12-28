/* eslint-disable nodus-internal/max-lines-warn -- адаптер задач движка маршрутов: субъект, факты и роли (#635) — одна точка версии задач для движка */
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  TASK_EVENTS,
  type DeciderSource,
  type FormLock,
  type ProjectRole,
  type TransitionFormInput,
  type WorkflowActorRole,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { buildStageFlagIndex } from '../../../core/lists/stage-flag-index.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
  WorkflowEntityAdapter,
  WorkflowEntityStage,
  WorkflowFormApplied,
  WorkflowFormMeta,
  WorkflowLockMeta,
  WorkflowStageChangeMeta,
} from '../../../core/ports/workflow-entity.port.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { actorRoles, audienceIds } from '../access/task-access.js';
import { TaskDeciders } from '../access/task-deciders.service.js';
import { resolveTaskAccess, TaskProjectRights } from '../access/task-project-rights.js';
import { countTotalResultFiles } from '../activity/result-files.helper.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { TaskFactsRepository } from '../tasks/task-facts.repository.js';
import { TasksQueryRepository } from '../tasks/tasks-query.repository.js';
import { lockProjectThenTask, runTaskTx } from '../tasks/task-lock.helper.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { StageMover } from './stage-mover.js';
import { TaskFormApplier } from './task-form.applier.js';
import { buildTaskSubjectsBatch } from './task-workflow-subject-batch.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { numberTaskTarget } from './task-numbering.js';

/** Пачка переноса/пересчёта задач публикации (своя транзакция на задачу). */
const BATCH = 100;
/** Системный идентификатор зрителя без прав при чтении раунда сбора для расчёта держателей. */
const NOBODY_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Адаптер задач для движка «Процессов» (ADR-0024): категория `task`.
 * Регистрируется в реестре по статическому `workflowCategory` (DiscoveryService).
 * Роли актора, флаги прав и факты гейтов — задачные; движок их не знает.
 * Смена стадии — общий помощник StageMover (события, «Мой план», completedAt).
 * Перенос и пересчёт публикации — пачками, своя транзакция на задачу,
 * идемпотентно (повтор ничего не находит).
 */
@Injectable()
export class TaskWorkflowAdapter implements WorkflowEntityAdapter {
  static readonly workflowCategory = 'task';
  readonly category = TaskWorkflowAdapter.workflowCategory;
  /** Для action-кнопок без условий «кто видит» держателем считается ответственный (#438). */
  readonly defaultActionRole: WorkflowActorRole = 'assignee';

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly tasks: TasksRepository,
    private readonly facts: TaskFactsRepository,
    private readonly mover: StageMover,
    private readonly forms: TaskFormApplier,
    @Inject(CHAT_MESSAGE_ACCESS) private readonly messages: ChatMessageAccess,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    private readonly projectRights: TaskProjectRights,
    private readonly deciders: TaskDeciders,
    private readonly events: EventBus,
    private readonly query: TasksQueryRepository,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() private readonly attachments?: TaskAttachmentsRepository,
  ) {}

  lock = (tx: TransactionClient, taskId: string): Promise<void> =>
    lockProjectThenTask(tx, { tasks: this.tasks, projects: this.projects }, taskId);

  async subject(
    tx: TransactionClient,
    taskId: string,
    actor: WorkflowActor,
    options?: { awaitingProbe?: boolean },
  ): Promise<WorkflowActorSubject> {
    const task = await this.tasks.findWithParticipants(taskId, tx);
    // Лёгкий режим расчёта держателей (`awaitingOf`, W3-27): экономит ~15 SQL на задачу.
    if (options?.awaitingProbe) {
      return {
        workflowId: task.workflowId,
        typeId: task.typeId,
        stageId: task.stageId,
        roles: new Set<string>(),
        bypassConditions: false,
        canOverrideGates: false,
        actsWithoutConditions: false,
        facts: {
          stageId: task.stageId,
          acceptRequired: false,
          creatorIsAssignee: task.creatorId === task.assigneeId,
          openSubtasks: 0,
          reviewSubtasks: 0,
          checklistDone: 0,
          checklistTotal: 0,
          spentMinutes: 0,
          description: '',
          deadline: task.deadline,
          assigneeId: task.assigneeId,
          plannedMinutes: task.plannedMinutes,
          hasResult: false,
          resultFileCount: 0,
          customFields: {},
          activeCustomFieldIds: new Set<string>(),
        },
      };
    }
    const roles = await this.projectRights.supplement(
      actorRoles(task, actor.id),
      actor.id,
      task.projectId,
      tx,
    );
    const facts = await this.facts.gateFacts(taskId, tx);
    const { resultMessageIds, resultAttachmentIds, resultFileIds = [], ...gateFacts } = facts;
    // Атрибуты, привязанные к типу задачи (#431, Р7; #646): гейт
    // «Заполнены поля» знает только доступные в карточке ключи. Неизвестный
    // или снятый с типа ключ не блокирует переход — иначе гейт на невидимом
    // поле сделал бы переход невыполнимым (зеркало писем).
    const definitions = await this.customFields.definitions(
      { target: { kind: 'process_type', id: task.typeId } },
      tx,
    );
    // Решающие (#433): факты актора и вакансии переходов текущей стадии.
    // Нет `decider_in` в маршруте — контекст undefined, лишних запросов нет.
    const deciderContext = await this.deciders.contextFor(
      tx,
      {
        id: task.id,
        workflowId: task.workflowId,
        stageId: task.stageId,
        systemState: task.systemState,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        projectId: task.projectId,
        confidential: task.confidential,
        customFields: task.customFields as Record<string, unknown>,
      },
      actor.id,
    );
    const pressTransitionIds = await this.press.submittableTransitionIds(
      tx,
      'task',
      taskId,
      actor.id,
      task.stageId,
    );
    const pressRoundExists = await this.press.hasOpenRound(tx, 'task', taskId, task.stageId);
    // Участие актора в открытом (или последнем завершённом на текущей стадии) сборе (#1440).
    const inOpenPress = this.press.isParticipantInOpenRound
      ? await this.press.isParticipantInOpenRound(tx, 'task', taskId, actor.id, task.stageId)
      : false;
    // Роли актора в проекте записи (#635): политика обхода проверок «руководство
    // проекта» и «роль в проекте». Личная задача — ролей нет.
    const projectRoles = task.projectId
      ? new Set((await this.projects.rolesIn(actor.id, [task.projectId], tx))[task.projectId] ?? [])
      : new Set<ProjectRole>();
    const access = await resolveTaskAccess(this.projectRights, actor, roles, task, undefined, tx);
    return {
      workflowId: task.workflowId,
      typeId: task.typeId,
      stageId: task.stageId,
      roles: new Set<string>(roles),
      bypassConditions: actor.permissions.includes(Permission.TASK_MANAGE_ANY),
      canOverrideGates: actor.permissions.includes(Permission.TASK_OVERRIDE_GATE),
      actsWithoutConditions: roles.has('creator') || roles.has('assignee'),
      windowAccess: {
        canEdit: access.canEdit,
        canEditCustomFields: access.canEditCustomFields,
        canDelegate: access.canDelegate,
        canLogTime: access.canLogTime,
        canCheck: access.canCheck,
      },
      ...(deciderContext
        ? {
            deciderFacts: deciderContext.facts,
            vacantDeciderTransitionIds: deciderContext.vacantTransitionIds,
          }
        : {}),
      ...(pressTransitionIds.size > 0 ? { pressTransitionIds } : {}),
      pressRoundExists,
      inOpenPress,
      projectRoles,
      facts: {
        ...gateFacts,
        activeCustomFieldIds: new Set(definitions.map((definition) => definition.id)),
        resultFileCount: await countTotalResultFiles(
          taskId,
          resultMessageIds,
          resultAttachmentIds,
          resultFileIds,
          { messages: this.messages, attachments: this.attachments },
          tx,
        ),
      },
    };
  }

  /** Батч-чтение субъектов для страницы канбана/списка (PERF-01). */
  subjectBatch(
    tx: TransactionClient,
    taskIds: readonly string[],
    actor: WorkflowActor,
  ): Promise<Map<string, WorkflowActorSubject>> {
    return buildTaskSubjectsBatch(
      {
        tasks: this.tasks,
        facts: this.facts,
        customFields: this.customFields,
        deciders: this.deciders,
        projects: this.projects,
        press: this.press,
        messages: this.messages,
        attachments: this.attachments,
      },
      tx,
      taskIds,
      actor,
    );
  }

  applyForm(
    tx: TransactionClient,
    taskId: string,
    actor: WorkflowActor,
    input: TransitionFormInput,
    meta?: WorkflowFormMeta,
  ): Promise<WorkflowFormApplied> {
    // Раздел «Регистрация» есть только у писем; задача его не исполняет
    // (страховка поверх сверки окна — проверки документа не пускают раздел
    // в задачный маршрут).
    if (input.registration) {
      throw new DomainException(
        ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
        'Registration section is not applicable to tasks',
        { missing: [], unexpected: ['registration'] },
      );
    }
    return this.forms.apply(tx, taskId, actor, input, meta);
  }

  /** Замки нажатой кнопки (#496, Р4): «Закрепить после нажатия». */
  applyLocks(
    tx: TransactionClient,
    taskId: string,
    actorId: string,
    locks: readonly FormLock[],
    meta: WorkflowLockMeta,
  ): Promise<void> {
    return this.forms.applyLocks(tx, taskId, actorId, locks, meta);
  }

  async applyStage(
    tx: TransactionClient,
    taskId: string,
    target: WorkflowEntityStage,
    actorId: string | null,
    meta: WorkflowStageChangeMeta,
  ): Promise<void> {
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const deciderTask = {
      id: task.id,
      workflowId: task.workflowId,
      stageId: task.stageId,
      systemState: task.systemState,
      creatorId: task.creatorId,
      assigneeId: task.assigneeId,
      projectId: task.projectId,
      confidential: task.confidential,
      customFields: task.customFields as Record<string, unknown>,
    };
    // Кого ждёт новый статус (#433): адресаты «Ждёт вашего решения» —
    // считаем до смены стадии, событие унесёт список в payload.
    const deciderIds = actorId
      ? (
          await this.deciders.idsForStage(tx, deciderTask, {
            id: target.id,
            systemState: target.systemState,
          })
        ).slice(0, 200)
      : [];
    // Держатели ролей кнопок нового статуса (#1416): передаём `target.systemState`,
    // чтобы при переходе в `closed` отсечь внешних участников секретного проекта.
    const roleActionUserIds =
      meta.cause !== 'workflow_migration' && meta.awaitingRoles?.length
        ? (await this.peopleOfRoles(tx, taskId, meta.awaitingRoles, target.systemState)).slice(
            0,
            200,
          )
        : [];
    await this.mover.apply(tx, task, target, actorId, {
      ...meta,
      ...(deciderIds.length > 0 ? { deciderIds } : {}),
      ...(roleActionUserIds.length > 0 ? { roleActionUserIds } : {}),
    });
    // Вход в стадию с коллективной кнопкой (#434): раунд и снимок состава
    // стартуют той же транзакцией, что и смена стадии; выход из такой стадии
    // закрывает открытый раунд.
    await this.press.ensureForStage(tx, 'task', taskId, {
      notify: true,
      actorId,
      ...(meta.pressReturnUserIds ? { returnUserIds: meta.pressReturnUserIds } : {}),
    });
    // После решения решающий остаётся наблюдателем без звука (В2).
    if (meta.wasDeciderOfTransition && actorId) {
      const added = await this.deciders.insertObserverIfAbsent(tx, deciderTask, actorId);
      if (added) {
        const fresh = await this.tasks.findWithParticipants(taskId, tx);
        const audience = await filterActiveTaskAudience(
          this.projects,
          fresh,
          audienceIds(fresh),
          tx,
        );
        await this.events.emit(
          tx,
          TASK_EVENTS.PARTICIPANTS_CHANGED,
          {
            taskId: fresh.id,
            number: fresh.number,
            projectId: fresh.projectId,
            audience,
            title: fresh.title,
            added: [{ userId: actorId, role: 'observer' }],
            removed: [],
            silent: true,
          },
          { actorId, aggregateType: 'task', aggregateId: fresh.id },
        );
      }
    }
  }

  /** Люди ролей задачи (#438, ADR-0026): обратная сторона `subject().roles` —
   *  только действующие сотрудники (постановщик, исполнитель и участники задачи). */
  async peopleOfRoles(
    tx: TransactionClient,
    taskId: string,
    roles: readonly string[],
    systemStateOverride?: string,
  ): Promise<string[]> {
    if (roles.length === 0) return [];
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const ids = new Set<string>();
    const roleSet = new Set(roles);
    if (roleSet.has('creator')) ids.add(task.creatorId);
    if (roleSet.has('assignee')) ids.add(task.assigneeId);
    for (const participant of task.participants) {
      if (roleSet.has(participant.role)) ids.add(participant.userId);
    }
    if (ids.size === 0) return [];
    const active = await this.profiles.filterActiveUserIds([...ids], tx);
    const effectiveTask =
      systemStateOverride !== undefined ? { ...task, systemState: systemStateOverride } : task;
    return filterActiveTaskAudience(this.projects, effectiveTask, active, tx);
  }

  /** Решающие `decider_in` задачи (#438): живые сотрудники с правом видеть задачу. */
  async decidersOf(
    tx: TransactionClient,
    taskId: string,
    sources: readonly DeciderSource[],
  ): Promise<string[]> {
    if (sources.length === 0) return [];
    const task = await this.tasks.findWithParticipants(taskId, tx);
    return this.deciders.idsForSources(
      tx,
      {
        id: task.id,
        workflowId: task.workflowId,
        stageId: task.stageId,
        systemState: task.systemState,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        projectId: task.projectId,
        confidential: task.confidential,
        customFields: task.customFields as Record<string, unknown>,
      },
      sources,
    );
  }

  /** Ожидающие отметки открытого сбора задачи (#438): для `sequential` — только
   *  первый по очереди; для `parallel` — все `waiting`/`returned`. */
  async pressWaiting(tx: TransactionClient, taskId: string): Promise<string[]> {
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const view = await this.press.viewForRecord('task', taskId, task.stageId, NOBODY_ID, false, tx);
    if (!view || view.completed) return [];
    const pending = view.entries
      .filter((entry) => entry.state === 'waiting' || entry.state === 'returned')
      .sort((a, b) => a.order - b.order);
    if (pending.length === 0) return [];
    // Отсеиваем уволенных ДО выбора первого в `sequential` (DATA-18),
    // чтобы деактивированный участник не затмил следующего активного.
    const active = new Set(
      await this.profiles.filterActiveUserIds(
        pending.map((entry) => entry.userId),
        tx,
      ),
    );
    const visible = new Set(
      await filterActiveTaskAudience(
        this.projects,
        task,
        pending.filter((entry) => active.has(entry.userId)).map((entry) => entry.userId),
        tx,
      ),
    );
    // Конфиденциальную задачу видят только её прямые участники (#461): внешние участники
    // сбора не должны попадать в `pressWaiting` и проекцию `task_action_holders`.
    const confidentialAllowed = task.confidential ? new Set(audienceIds(task)) : null;
    const activePending = pending.filter(
      (entry) =>
        visible.has(entry.userId) &&
        (!confidentialAllowed || confidentialAllowed.has(entry.userId)),
    );
    return (view.order === 'sequential' ? activePending.slice(0, 1) : activePending).map(
      (entry) => entry.userId,
    );
  }

  async countByStages(
    stageIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Record<string, number>> {
    if (stageIds.length === 0) return {};
    const rows = await this.tasks.countByStages(stageIds, tx);
    const counts: Record<string, number> = {};
    for (const row of rows) counts[row.stageId] = row.count;
    return counts;
  }

  /** Перенос задач архивированной стадии пачками keyset (идемпотентно:
   *  стадия уже архивирована, но задачи остаются до переноса). */
  async migrateStage(fromStageId: string, toStage: WorkflowEntityStage): Promise<number> {
    let moved = 0;
    for (;;) {
      const batch = await this.tasks.idsByStage(fromStageId, BATCH);
      if (batch.length === 0) break;
      for (const { id } of batch) {
        await runTaskTx(this.txRunner, async (tx) => {
          await lockProjectThenTask(tx, { tasks: this.tasks, projects: this.projects }, id);
          const task = await this.tasks.findWithParticipants(id, tx);
          if (task.stageId !== fromStageId || task.deletedAt != null) return;
          let resolvedStage = toStage;
          if (resolvedStage.isResultIssued === undefined && this.catalog) {
            const stages = await this.catalog.liveStages(task.workflowId, tx);
            const isResultIssued = buildStageFlagIndex(
              stages.map((s) => ({
                id: s.id,
                workflowId: task.workflowId,
                sortOrder: s.sortOrder,
                systemState: s.systemState,
                outcome: s.outcome,
                resultIssued: s.resultIssued ?? false,
              })),
            ).issuedStageIds.has(toStage.id);
            resolvedStage = { ...toStage, isResultIssued };
          }
          await this.mover.apply(tx, task, resolvedStage, null, {
            transitionId: null,
            cause: 'workflow_migration',
          });
          await this.press.ensureForStage(tx, 'task', id);
        });
        moved += 1;
      }
    }
    return moved;
  }

  /** Смена группы статуса: состояние и completedAt каждой задачи. */
  async restateStage(stageId: string, systemState: string): Promise<number> {
    let restated = 0;
    for (;;) {
      const batch = await this.tasks.idsToRestate(stageId, systemState, BATCH);
      if (batch.length === 0) break;
      for (const { id } of batch) {
        await runTaskTx(this.txRunner, async (tx) => {
          await lockProjectThenTask(tx, { tasks: this.tasks, projects: this.projects }, id);
          const task = await this.tasks.findWithParticipants(id, tx);
          if (task.deletedAt != null) return;
          await this.mover.restate(tx, task, systemState);
        });
        restated += 1;
      }
    }
    return restated;
  }

  async numberTarget(
    tx: TransactionClient,
    taskId: string,
    actor: WorkflowActor,
  ): Promise<NumberTarget> {
    return numberTaskTarget(
      { tasks: this.tasks, projects: this.projects, query: this.query },
      tx,
      taskId,
      actor,
    );
  }

  async applyNumbers(
    tx: TransactionClient,
    taskId: string,
    actorId: string,
    numbers: Readonly<Record<string, string>>,
  ): Promise<void> {
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const next = { ...(task.customFields as Record<string, unknown>), ...numbers };
    await this.tasks.updateFields(tx, taskId, { customFields: next as never });
    const audience = await filterActiveTaskAudience(this.projects, task, audienceIds(task), tx);
    await this.events.emit(
      tx,
      TASK_EVENTS.UPDATED,
      {
        taskId: task.id,
        number: task.number,
        audience,
        fields: Object.keys(numbers).map((fieldId) => `cf.${fieldId}`),
        customFieldChanges: Object.entries(numbers).map(([fieldId, display]) => ({
          fieldId,
          from: null,
          to: display,
        })),
      },
      { actorId, aggregateType: 'task', aggregateId: task.id },
    );
  }
}
