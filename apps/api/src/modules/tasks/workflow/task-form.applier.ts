/* eslint-disable nodus-internal/max-lines-warn -- применение полей, времени, итогов и замков окна перехода в одной транзакции движка (#380, #496, #1961) */
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  fieldLocksOf,
  mergeLocks,
  TASK_EVENTS,
  type FormLock,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../core/ports/file-object-reader.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type {
  WorkflowActor,
  WorkflowFormApplied,
  WorkflowFormMeta,
  WorkflowLockMeta,
} from '../../../core/ports/workflow-entity.port.js';
import { CHAT_MESSAGE_ACCESS, type ChatMessageAccess } from '../../chat/message-access.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  FORMULA_TITLE_EVALUATOR,
  type FormulaTitleEvaluator,
} from '../../custom-fields/ports/formula-title.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { actorRoles, audienceIds } from '../access/task-access.js';
import { resolveTaskAccess, TaskProjectRights } from '../access/task-project-rights.js';
import { ResultRevisions } from '../activity/result-revisions.js';
import { ResultsRepository } from '../activity/results.repository.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { applyTaskFormResult } from './task-form-result.helper.js';
import { recomputeHiddenTaskTitle } from '../tasks/task-auto-title.js';
import { TasksRepository } from '../tasks/tasks.repository.js';
import { TaskFieldsWriter, type TaskFieldsWrite } from '../tasks/task-fields.writer.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import { filterActiveTaskAudience } from '../tasks/task-project-move.guard.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { TimeService } from '../time/time.service.js';

/**
 * Окно перехода задачи (#380): применение введённого в транзакции движка.
 * Поля — общий писатель правки (права `canEdit`), трудозатраты — логика
 * учёта времени (`canLogTime`), итог — ревизия с проверкой сообщений беседы
 * задачи (`canCheck`); любая ошибка откатывает весь переход. В журнал
 * уходит только реально изменённое.
 */
@Injectable()
export class TaskFormApplier {
  constructor(
    private readonly tasks: TasksRepository,
    private readonly writer: TaskFieldsWriter,
    private readonly formulas: TaskFormulaService,
    private readonly time: TimeService,
    private readonly revisions: ResultRevisions,
    @Inject(CHAT_MESSAGE_ACCESS) private readonly messages: ChatMessageAccess,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    private readonly eventBus: EventBus,
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional()
    @Inject(FORMULA_TITLE_EVALUATOR)
    private readonly titleEvaluator?: FormulaTitleEvaluator,
    @Optional() private readonly projectRights?: TaskProjectRights,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
    @Optional() private readonly resultsRepo?: ResultsRepository,
    @Optional() private readonly attachments?: TaskAttachmentsRepository,
    @Optional() @Inject(FILE_OBJECT_READER) private readonly fileReader?: FileObjectReader,
  ) {}

  async apply(
    tx: TransactionClient,
    taskId: string,
    actor: WorkflowActor,
    input: TransitionFormInput,
    meta?: WorkflowFormMeta,
  ): Promise<WorkflowFormApplied> {
    const task = await this.tasks.findWithParticipants(taskId, tx);
    let current = task;
    const initialRoles = this.projectRights
      ? await this.projectRights.supplement(
          actorRoles(task, actor.id),
          actor.id,
          task.projectId,
          tx,
        )
      : actorRoles(task, actor.id);
    let access = await resolveTaskAccess(
      this.projectRights,
      actor,
      initialRoles,
      task,
      undefined,
      tx,
    );
    const fields: Record<string, { from: unknown; to: unknown }> = {};
    let timeEntryId: string | null = null;
    let result: WorkflowFormApplied['result'] = null;
    let previousAssigneeId: string | null = null;

    // Окно может прислать формульные слоты (always-send) даже актору без
    // права правки. Это не его ручной ввод: переход не блокируем, поля
    // просто не применяем (иначе 403 на пустом месте). Гранулярно (#1961):
    // - системные поля, явно выведенные админом в окно разрешённого перехода (`writableKeys`),
    //   доступны рабочему участнику задачи (`canEditCustomFields`), чтобы маршруты с
    //   окнами не ломались при выключенном `task.assignee_edit`;
    // - вне `writableKeys`: шапка → `canEdit`, ответственный → `canDelegate`,
    //   кастомные атрибуты → `canEditCustomFields`; автоматизация (#634) пишет всё.
    const canWriteCore = (key: string) =>
      access.canEdit ||
      Boolean(meta?.automation) ||
      (access.canEditCustomFields && Boolean(meta?.writableKeys?.has(key)));
    const canApplyAssignee =
      access.canDelegate ||
      Boolean(meta?.automation) ||
      (access.canEditCustomFields && Boolean(meta?.writableKeys?.has('assignee')));
    const canApplyCustom = access.canEditCustomFields || Boolean(meta?.automation);
    if (
      input.fields &&
      (access.canEdit || canApplyAssignee || canApplyCustom || Boolean(meta?.automation))
    ) {
      const patch: TaskFieldsWrite = {};
      const keys: string[] = [];
      if (
        canWriteCore('description') &&
        input.fields.description !== undefined &&
        input.fields.description !== task.description
      ) {
        patch.description = input.fields.description;
        keys.push('description');
        fields.description = { from: task.description, to: input.fields.description };
      }
      if (canWriteCore('deadline') && input.fields.deadline !== undefined) {
        // null — человек очистил срок в окне; пустая строка контрактом не
        // допускается, поэтому `undefined` остаётся «не трогали».
        const to =
          input.fields.deadline === null ? null : new Date(input.fields.deadline).toISOString();
        const current = task.deadline?.toISOString() ?? null;
        if (to !== current) {
          patch.deadline = to;
          keys.push('deadline');
          fields.deadline = { from: current, to };
        }
      }
      if (
        canWriteCore('plannedMinutes') &&
        input.fields.plannedMinutes !== undefined &&
        input.fields.plannedMinutes !== task.plannedMinutes
      ) {
        patch.plannedMinutes = input.fields.plannedMinutes;
        keys.push('plannedMinutes');
        fields.plannedMinutes = { from: task.plannedMinutes, to: input.fields.plannedMinutes };
      }
      if (
        canApplyAssignee &&
        input.fields.assigneeId !== undefined &&
        input.fields.assigneeId !== task.assigneeId
      ) {
        // Проверяем активность нового ответственного в БД (W3-15).
        if (this.profiles) {
          const active = await this.profiles.filterActiveUserIds([input.fields.assigneeId], tx);
          if (active.length === 0) {
            throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Unknown or inactive user', {
              userIds: [input.fields.assigneeId],
            });
          }
        }
        // Закрытый проект (#541, #1794; проект уже залочен адаптером до задачи, W3-09):
        // менять ответственного в закрытом проекте может только рабочий участник или полный надзор.
        if (task.projectId) {
          if (
            this.projects.canActorManageTaskParticipants &&
            !(await this.projects.canActorManageTaskParticipants(actor, task.projectId, tx))
          ) {
            throw DomainException.forbidden('Only project members can change task assignee');
          }
          if (this.projects.assertTaskMembersAllowed) {
            await this.projects.assertTaskMembersAllowed(
              actor,
              task.projectId,
              [input.fields.assigneeId],
              tx,
            );
          } else {
            await this.projects.assertMembersAllowed(task.projectId, [input.fields.assigneeId], tx);
          }
        }
        patch.assigneeId = input.fields.assigneeId;
        previousAssigneeId = task.assigneeId;
        keys.push('assigneeId');
        fields.assignee = { from: task.assigneeId, to: input.fields.assigneeId };
      }
      // Кастомные атрибуты окна (#431, Р7): значения идут общим писателем —
      // проверка типов и ссылок, журнал изменений и событие там же.
      // Формульно-заблокированные поля отфильтрованы (решение владельца по
      // #660): always-send слот с префиллом формулы не должен ни убить
      // формулу ячейки, ни получить 422 — переход не блокируется.
      const customPatch = canApplyCustom ? (input.fields.customFields ?? {}) : {};
      const locked =
        Object.keys(customPatch).length > 0
          ? await this.formulaCells.lockedFieldIds(tx, 'task', taskId, Object.keys(customPatch))
          : new Set<string>();
      const unlockedPatch = Object.fromEntries(
        Object.entries(customPatch).filter(([fieldId]) => !locked.has(fieldId)),
      );
      if (Object.keys(unlockedPatch).length > 0) patch.customFields = unlockedPatch;
      if (keys.length > 0 || patch.customFields) {
        // Окно пишет свои поля мимо замка записи (В10), остальное закреплённое
        // — 422 `FIELD_LOCKED`; причины окно не спрашивает (её даёт PATCH).
        const written = await this.writer.apply(tx, actor, task, patch, keys, {
          ...(meta ? { writableKeys: meta.writableKeys } : {}),
          ...(meta?.targetSystemState ? { effectiveSystemState: meta.targetSystemState } : {}),
          ...(patch.assigneeId !== undefined && meta?.writableKeys?.has('assignee')
            ? { skipDelegateObserver: true }
            : {}),
        });
        for (const change of written.customFieldChanges) {
          fields[`cf.${change.fieldId}`] = { from: change.from, to: change.to };
        }
        // Синхронный пересчёт формул в той же tx (#632): ответ перехода и
        // следующий GET несут свежие значения (обработчик опаздывает на
        // цикл диспетчера — карточка «отстаёт на шаг»).
        if (written.customFieldChanges.length > 0) {
          const fieldIds = written.customFieldChanges.map((change) => change.fieldId);
          if (meta?.targetSystemState) {
            await this.formulas.recalcOwnAfterValuesChange(tx, actor.id, taskId, fieldIds, {
              effectiveSystemState: meta.targetSystemState,
            });
          } else {
            await this.formulas.recalcOwnAfterValuesChange(tx, actor.id, taskId, fieldIds);
          }
        }
        // Пересчёт скрытого автоназвания после правки полей в окне перехода (#1616).
        if (this.catalog && this.titleEvaluator) {
          await recomputeHiddenTaskTitle({
            tx,
            repo: this.tasks,
            catalog: this.catalog,
            titleEvaluator: this.titleEvaluator,
            taskId,
            typeId: task.typeId,
            actor,
          });
        }
        // Сначала добавляем нового ответственного, затем снимаем прежнего и нового
        // (бывший соисполнитель, ставший ответственным, снимается из сбора `coexecutors`, W3-10),
        // с `skipAutoComplete: true`, чтобы замена участника не запускала вложенный автопереход (#965).
        if (patch.assigneeId) await this.press.syncAdded(tx, 'task', taskId, patch.assigneeId);
        if (previousAssigneeId) {
          const removeIds = patch.assigneeId
            ? [previousAssigneeId, patch.assigneeId]
            : [previousAssigneeId];
          await this.press.syncRemoved(tx, 'task', taskId, removeIds, actor, undefined, {
            skipAutoComplete: true,
          });
        }
        // Смена ответственного меняет права на СЛЕДУЮЩИЕ разделы: время и
        // итог перепроверяются по свежим ролям (с учётом руководства проекта, W3-14).
        const fresh = await this.tasks.findWithParticipants(taskId, tx);
        if (fresh.title !== task.title) {
          fields.title = { from: task.title, to: fresh.title };
        }
        current = fresh;
        const freshRoles = this.projectRights
          ? await this.projectRights.supplement(
              actorRoles(fresh, actor.id),
              actor.id,
              fresh.projectId,
              tx,
            )
          : actorRoles(fresh, actor.id);
        access = await resolveTaskAccess(
          this.projectRights,
          actor,
          freshRoles,
          fresh,
          undefined,
          tx,
        );
      }
    }

    if (input.time) {
      if (!access.canLogTime && !meta?.pressCompletion) {
        throw DomainException.forbidden('Time logging not allowed');
      }
      const taskTarget = { id: task.id, projectId: task.projectId };
      const entry = meta?.targetSystemState
        ? await this.time.addManualInTx(tx, actor.id, taskTarget, input.time, {
            effectiveSystemState: meta.targetSystemState,
          })
        : await this.time.addManualInTx(tx, actor.id, taskTarget, input.time);
      timeEntryId = entry.id;
    }

    if (input.result) {
      result = await applyTaskFormResult(
        {
          messages: this.messages,
          revisions: this.revisions,
          resultsRepo: this.resultsRepo,
          attachments: this.attachments,
          fileReader: this.fileReader,
        },
        tx,
        taskId,
        current,
        actor,
        access.canCheck,
        input.result,
        meta,
      );
    }

    return { fields, timeEntryId, result };
  }

  /**
   * Замки нажатой кнопки (#496, Р4): «Закрепить после нажатия» ставится в
   * той же транзакции. Слияние — контрактное (`mergeLocks`, I-L8): строже
   * побеждает, повтор идемпотентен; сам замок не снимается никогда.
   */
  async applyLocks(
    tx: TransactionClient,
    taskId: string,
    actorId: string,
    locks: readonly FormLock[],
    meta: WorkflowLockMeta,
  ): Promise<void> {
    if (locks.length === 0) return;
    const task = await this.tasks.findWithParticipants(taskId, tx);
    const current = fieldLocksOf(task.fieldLocks);
    const merged = mergeLocks(current, locks, {
      lockedAt: new Date().toISOString(),
      lockedBy: actorId,
      source: { kind: 'transition', transitionId: meta.transitionId, name: meta.transitionName },
    });
    const next = merged;
    const changed = locks
      .filter((lock) => current[lock.key] !== next[lock.key])
      .map((lock) => ({ key: lock.key, editors: next[lock.key]!.editors }));
    if (changed.length === 0) return;
    await this.tasks.updateFields(tx, taskId, { fieldLocks: next });
    const audience = await filterActiveTaskAudience(
      this.projects,
      meta.targetSystemState ? { ...task, systemState: meta.targetSystemState } : task,
      audienceIds(task),
      tx,
    );
    // Маркер замков (#496, Р9): без `customFieldChanges` пересчёт формул на
    // этом payload ничего не делает; история и аудит видят кнопку-источник.
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.UPDATED,
      {
        taskId,
        number: task.number,
        audience,
        fields: ['locks'],
        locks: changed,
      },
      { actorId, aggregateType: 'task', aggregateId: taskId },
    );
  }
}
