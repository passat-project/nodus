import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  fieldLocksOf,
  mergeLocks,
  TASK_EVENTS,
  type FormLock,
  type SystemFileRef,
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
import { actorRoles, audienceIds, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { extractDirectResultFileIds } from '../activity/result-files.helper.js';
import { ResultRevisions } from '../activity/result-revisions.js';
import { assertTaskResultFilesExist } from '../activity/results-mutation.helper.js';
import { ResultsRepository } from '../activity/results.repository.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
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
    let access = taskAccess(initialRoles, actor.permissions);
    const fields: Record<string, { from: unknown; to: unknown }> = {};
    let timeEntryId: string | null = null;
    let result: WorkflowFormApplied['result'] = null;
    let previousAssigneeId: string | null = null;

    // Окно может прислать формульные слоты (always-send) даже актору без
    // права правки. Это не его ручной ввод: переход не блокируем, поля
    // просто не применяем (иначе 403 на пустом месте). Перевод шагом
    // кнопки/правила (#634) — другое дело: окно пишется от имени системы,
    // настройку задал автор маршрута, поэтому права нажавшего не спрашиваем.
    if (input.fields && (access.canEdit || meta?.automation)) {
      const patch: TaskFieldsWrite = {};
      const keys: string[] = [];
      if (input.fields.description !== undefined && input.fields.description !== task.description) {
        patch.description = input.fields.description;
        keys.push('description');
        fields.description = { from: task.description, to: input.fields.description };
      }
      if (input.fields.deadline !== undefined) {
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
        input.fields.plannedMinutes !== undefined &&
        input.fields.plannedMinutes !== task.plannedMinutes
      ) {
        patch.plannedMinutes = input.fields.plannedMinutes;
        keys.push('plannedMinutes');
        fields.plannedMinutes = { from: task.plannedMinutes, to: input.fields.plannedMinutes };
      }
      if (input.fields.assigneeId !== undefined && input.fields.assigneeId !== task.assigneeId) {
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
      const customPatch = input.fields.customFields ?? {};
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
        });
        for (const change of written.customFieldChanges) {
          fields[`cf.${change.fieldId}`] = { from: change.from, to: change.to };
        }
        // Синхронный пересчёт формул в той же tx (#632): ответ перехода и
        // следующий GET несут свежие значения (обработчик опаздывает на
        // цикл диспетчера — карточка «отстаёт на шаг»).
        if (written.customFieldChanges.length > 0) {
          await this.formulas.recalcOwnAfterValuesChange(
            tx,
            actor.id,
            taskId,
            written.customFieldChanges.map((change) => change.fieldId),
          );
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
        access = taskAccess(freshRoles, actor.permissions);
      }
    }

    if (input.time) {
      if (!access.canLogTime && !meta?.pressCompletion) {
        throw DomainException.forbidden('Time logging not allowed');
      }
      const entry = await this.time.addManualInTx(
        tx,
        actor.id,
        { id: task.id, projectId: task.projectId },
        input.time,
      );
      timeEntryId = entry.id;
    }

    if (input.result) {
      if (!access.canCheck && !meta?.pressCompletion && !meta?.automation) {
        throw DomainException.forbidden('Result change not allowed');
      }
      const messageIds = [...new Set(input.result.messageIds)];
      const attachmentIds = [...new Set(input.result.attachmentIds ?? [])];
      // Чужое/удалённое/чужая беседа — одинаковый 404 (без оракула).
      const snaps = await this.messages.taskMessages(taskId, messageIds, actor.id, tx);
      if (snaps.length !== messageIds.length) {
        throw DomainException.notFound('Message not found');
      }
      // Выбранный файл обязан быть вложением этих сообщений (#965).
      const allowed = new Set(snaps.flatMap((snap) => snap.attachmentIds));
      if (attachmentIds.some((id) => !allowed.has(id))) {
        throw DomainException.notFound('Attachment not found');
      }
      // Прямые файлы результата (#1848, #1916):
      // - при явной передаче `fileIds` проверяем принадлежность всех файлов живым вложениям задачи;
      // - если `fileIds` не передан (`undefined`), наследуем живые прямые `fileIds` актуального итога,
      //   чтобы правка текста в окне перехода не затирала уже прикреплённые файлы в `[]`.
      const fileIds = await this.resolveResultFileIds(taskId, input.result.fileIds, tx);
      const filesMeta = await this.buildResultFilesMeta(fileIds, tx);
      const created = await this.revisions.create(
        tx,
        actor.id,
        current,
        {
          text: input.result.text,
          messageIds,
          attachmentIds,
          ...(fileIds.length > 0 ? { fileIds } : {}),
        },
        snaps,
        { fromTransition: true, ...(filesMeta.length > 0 ? { filesMeta } : {}) },
      );
      result = {
        resultId: created.result.id,
        fileCount: created.fileCount,
        messageCount: messageIds.length,
      };
    }

    return { fields, timeEntryId, result };
  }

  /**
   * Валидирует переданные прямые `fileIds` итога или наследует живые прямые файлы
   * предыдущей актуальной ревизии, если поле `fileIds` не передано (#1848, #1916).
   */
  private async resolveResultFileIds(
    taskId: string,
    requestedFileIds: readonly string[] | undefined,
    tx: TransactionClient,
  ): Promise<string[]> {
    if (requestedFileIds !== undefined) {
      const unique = [...new Set(requestedFileIds)];
      if (unique.length > 0) {
        await assertTaskResultFilesExist(taskId, unique, this.attachments, tx);
      }
      return unique;
    }
    if (!this.resultsRepo) return [];
    const previous = await this.resultsRepo.findCurrent(taskId, tx);
    if (!previous) return [];
    const prevIds = extractDirectResultFileIds(previous);
    if (prevIds.length === 0 || !this.attachments) return prevIds;
    const live = await this.attachments.findLiveByTaskAndFileIds(taskId, prevIds, tx);
    const liveSet = new Set(live.map((item) => item.fileId));
    return prevIds.filter((id) => liveSet.has(id));
  }

  /** Собирает метаданные прямых файлов итога для системной карточки `task_result_set` (#1848). */
  private async buildResultFilesMeta(
    fileIds: readonly string[],
    tx: TransactionClient,
  ): Promise<SystemFileRef[]> {
    if (fileIds.length === 0 || !this.fileReader) return [];
    const refs = await this.fileReader.refs(fileIds, tx);
    const byId = new Map(refs.map((ref) => [ref.id, ref]));
    const out: SystemFileRef[] = [];
    for (const fileId of fileIds.slice(0, 20)) {
      const ref = byId.get(fileId);
      if (!ref) continue;
      out.push({ fileId, name: ref.name, mime: ref.mime, size: ref.size });
    }
    return out;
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
    const audience = await filterActiveTaskAudience(this.projects, task, audienceIds(task), tx);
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
