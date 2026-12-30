/* eslint-disable nodus-internal/max-lines-warn -- единый писатель полей задачи в tx: валидация, замки, делегирование и события (#380, #1961) */
import { Inject, Injectable } from '@nestjs/common';
import {
  effectiveTaskCreationForm,
  ErrorCode,
  type AuthUser,
  type CustomFieldValue,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { ParticipantsRepository } from '../participants/participants.repository.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
  type RegistryFieldChange,
} from '../../custom-fields/ports/custom-field-registry.port.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { emitCascadeTaskNodeMove } from './task-branch.js';
import {
  emitCascadeTaskPlaceMoveBatchFromArgs,
  type CascadePlaceBatchArgs,
} from './task-reparent.helper.js';
import { assertTaskRequiredFieldsKept } from './task-create.policy.js';
import { TaskFactsRepository } from './task-facts.repository.js';
import {
  assertFieldLocks,
  assertStageReadOnlyFields,
  lockValuesOf,
} from './task-field-locks.guard.js';
import { TasksRepository, type TaskFieldsPatch } from './tasks.repository.js';
import {
  applyBasicTaskPatchFields,
  assertChangedTaskDatesValid,
  assertValidParentLinkInTx,
  emitTaskFieldWriteEvents,
} from './task-fields-writer.helper.js';
import { emitTaskStageReorder } from './task-updated-payload.helper.js';
import { stopOpenTimersForTaskUsers } from '../time/task-timer-stop.helper.js';

/** Строка задачи для правки полей: хватает идентичности, типа (обязательные
 *  поля формы создания, #432) и текущих значений, которые пишут события
 *  (TaskListRow подходит структурно). */
export interface TaskFieldsRow {
  id: string;
  number: number;
  typeId: string;
  parentId: string | null;
  assigneeId: string;
  projectId: string | null;
  /** Текущий узел структуры (#467) — прежнее значение в событии. */
  nodeId: string | null;
}

/** Правка полей задачи в транзакции вызывающего. Ключи — только те, что
 *  реально меняются (PATCH — присланные; окно перехода — дифф, #380). */
export interface TaskFieldsWrite {
  title?: string;
  description?: string;
  priority?: string;
  plannedMinutes?: number | null;
  parentId?: string | null;
  deadline?: string | null;
  assigneeId?: string;
  /** Перенос в другой проект или отвязка (#52 Р4): валидацию привязки
   *  (видимость/состав секретного/архив) делает вызывающий ДО транзакции. */
  projectId?: string | null;
  /** Узел структуры проекта (#467): null — убрать из структуры («Без узла»);
   *  узел обязан принадлежать проекту задачи (порт, 422). В одном патче с
   *  projectId узел СБРАСЫВАЕТСЯ — узел старого проекта не переносится. */
  nodeId?: string | null;
  /** Патч кастомных атрибутов (#431): `null` удаляет ключ, проверка — порт. */
  customFields?: Record<string, CustomFieldValue | null>;
}

/**
 * Единый писатель полей задачи (#380): вынесен из TaskEditService.applyFields
 * без изменения поведения, чтобы окно перехода правила поля той же доменной
 * логикой (локи, перепривязка, смена ответственного, события), а не копией.
 * Вызывается только внутри транзакции сервиса; права проверяет вызывающий.
 */
@Injectable()
export class TaskFieldsWriter {
  constructor(
    private readonly repo: TasksRepository,
    private readonly facts: TaskFactsRepository,
    private readonly eventBus: EventBus,
    private readonly participantsRepo: ParticipantsRepository,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly customFields: CustomFieldRegistry,
    @Inject(FORMULA_CELLS) private readonly formulaCells: FormulaCells,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
  ) {}

  async apply(
    tx: TransactionClient,
    actor: { id: string; permissions: readonly string[] },
    row: TaskFieldsRow,
    patch: TaskFieldsWrite,
    fields: readonly string[],
    opts: {
      formulaWrite?: boolean;
      formulaDepth?: number;
      foreignWrite?: boolean;
      /** Системная запись шагом маршрута (`set_fields`, `add_registry_row.saveToField`):
       *  обходит ограничение ручной правки `readOnlyFields` стадии, сохраняя замки и валидацию. */
      stepWrite?: boolean;
      /** Точечный список атрибутов с системной проверкой существования ссылки
       *  (например `saveToField` шага реестра), при сохранении замков/формул (#636). */
      trustedFieldIds?: ReadonlySet<string>;
      /** Ключи окна кнопки, которые оно пишет мимо замка (Р4, В10):
       *  настроенный раздел «Поля» и пустые поля из условия «Заполнены». */
      writableKeys?: ReadonlySet<string>;
      /** Причина ручной правки закреплённого (3..500): только PATCH карточки
       *  и участники; окно кнопки причины не спрашивает. */
      lockReason?: string;
      /** Не добавлять прежнего ответственного наблюдателем при передаче через окно
       *  кнопки перехода маршрута (#741, #1961): там передача по процессу выводит
       *  исполнителя из задачи, в отличие от ручного делегирования в карточке. */
      skipDelegateObserver?: boolean;
      /** Целевое системное состояние стадии при вызове из окна перехода (#2038). */
      effectiveSystemState?: string;
    } = {},
  ): Promise<{ customFieldChanges: RegistryFieldChange[] }> {
    const reparent = patch.parentId !== undefined;
    const projectChanged = patch.projectId !== undefined && patch.projectId !== row.projectId;
    const effectiveProjectId = patch.projectId !== undefined ? patch.projectId : row.projectId;
    // Канонический порядок блокировок (W3-09): структура проекта → дерево задач → строка задачи.
    if (patch.nodeId !== undefined && patch.nodeId !== null) {
      if (!effectiveProjectId) {
        throw new DomainException(ErrorCode.PROJECT_NODE_INVALID, 'Node is not available', {
          nodeId: patch.nodeId,
        });
      }
      await this.projects.lockNodeStructure(tx, effectiveProjectId);
    }
    // Смены родителя сериализуются одной advisory-блокировкой транзакции
    // (построчные локи не ловят циклы из 4+ узлов) — и берётся она ДО замка
    // строки: единый порядок захвата во всех транзакциях, без 40P01 с
    // FK-проверкой parent_id (security-гейт #37, р.2–3). Смены редки.
    if (reparent) await this.repo.lockTree(tx);
    await this.repo.lock(tx, row.id);
    // Замки записи (#496, Р4): проверка — на ЗАФИКСИРОВАННОЙ строке, до
    // записи, и по фактическим изменениям (правка «тем же значением» замок
    // не трогает). Формульная запись — не ручная правка (как с обязательными
    // полями): ячейку пишет система.
    const before = await this.repo.findWithParticipants(row.id, tx);
    if ('deletedAt' in before && before.deletedAt != null) {
      throw DomainException.notFound('Task not found');
    }
    const beforeLockValues = lockValuesOf(before);
    // Поля «только чтение» текущего статуса (#557, #1978, ADR-0037 п.4): ручная
    // правка заблокированных статусом полей в карточке запрещена (422 STAGE_FIELD_READ_ONLY).
    // Исключения: системная запись шагом маршрута (`stepWrite`), формулы (`formulaWrite`)
    // и поля, явно выведенные в окне кнопки перехода/действия (`writableKeys`).
    if (!opts.formulaWrite && !opts.stepWrite && typeof this.catalog.stagesByIds === 'function') {
      const [currentStage] = await this.catalog.stagesByIds([before.stageId], tx);
      assertStageReadOnlyFields(
        currentStage?.readOnlyFields,
        beforeLockValues,
        patch,
        opts.writableKeys,
      );
    }
    const lockResult = opts.formulaWrite
      ? null
      : assertFieldLocks(before.fieldLocks, before.creatorId, beforeLockValues, actor, patch, opts);
    if (reparent) {
      // Права на прежнего родителя проверены по снимку до транзакции —
      // параллельная перепривязка их обесценивает: конфликт, а не обход.
      const freshParentId = await this.repo.parentIdOf(tx, row.id);
      if (freshParentId !== row.parentId) {
        throw DomainException.conflict('Task parent changed concurrently');
      }
    }
    const effectiveParentId = patch.parentId !== undefined ? patch.parentId : before.parentId;
    if ((reparent || projectChanged) && effectiveParentId) {
      await assertValidParentLinkInTx({
        tx,
        repo: this.repo,
        projects: this.projects,
        taskId: row.id,
        beforeConfidential: Boolean(before.confidential),
        effectiveParentId,
        effectiveProjectId,
        explicitParentId: patch.parentId,
      });
    }
    // Узел структуры (#467, #1965): валидна привязка только к ЭФФЕКТИВНОМУ проекту
    // патча. Смена проекта без явного `nodeId` всегда обнуляет старый узел;
    // если `nodeId` передан явно (перенос ветки к новому родителю в папке), он уже
    // проверен через `assertNodeAllowed(effectiveProjectId, patch.nodeId, tx)`.
    let nodeReset = false;
    if (patch.nodeId !== undefined && patch.nodeId !== null && effectiveProjectId) {
      await this.projects.assertNodeAllowed(effectiveProjectId, patch.nodeId, tx);
    }
    if (projectChanged && patch.nodeId === undefined) nodeReset = true;
    // Формульная запись — не ручная правка: пустой результат/ошибка ячейки
    // не должны блокировать сохранение формулы проверкой обязательных полей
    // (Р13: ошибка живёт в ячейке, а не отменяет действие). Учитываем форму ветки старта (#1808 Р6).
    if (!opts.formulaWrite) {
      const type = await this.catalog.typeById(row.typeId);
      if (type) {
        assertTaskRequiredFieldsKept(
          type,
          patch,
          effectiveTaskCreationForm(type, before.creationBranchId),
        );
      }
    }
    const data: TaskFieldsPatch = {};
    // Накопитель замков после разрешённой ручной правки (lastChange, Р4).
    if (lockResult) data.fieldLocks = lockResult.locks;
    /** Фактическая смена срока — считается до записи (нужна и флагу #1031,
     *  и событию #996). */
    const deadlineChanged = applyBasicTaskPatchFields(data, before.deadline, patch, nodeReset);
    // Значения атрибутов читаются и пишутся под замком строки: параллельные
    // PATCH сливаются по ключам, а не перетирают карту целиком (#431).
    let fieldChanges: RegistryFieldChange[] = [];
    const newAssigneeId =
      patch.assigneeId !== undefined && patch.assigneeId !== before.assigneeId
        ? patch.assigneeId
        : undefined;
    const reassigned = newAssigneeId !== undefined;
    let delegatedObserverAdded = false;
    if (newAssigneeId !== undefined) {
      // #1166, #1676: новый ответственный должен сам получить напоминание и просрочку —
      // флаги прежнего адресата снимаем (срок не менялся).
      Object.assign(data, {
        assigneeId: newAssigneeId,
        overdueNotifiedAt: null,
        deadlineSoonNotifiedAt: null,
      });
      // Новый ответственный перестаёт быть соисполнителем/наблюдателем.
      await this.participantsRepo.remove(tx, row.id, newAssigneeId);
      // Делегирование (#1961): когда сам ответственный (не постановщик) передаёт
      // задачу другому через карточку, он автоматически остаётся в наблюдателях, если ещё не участник.
      if (
        !opts.skipDelegateObserver &&
        actor.id === before.assigneeId &&
        actor.id !== before.creatorId &&
        !before.participants.some((p) => p.userId === actor.id) &&
        typeof this.participantsRepo.assignRole === 'function'
      ) {
        await this.participantsRepo.assignRole(tx, row.id, actor.id, 'observer');
        delegatedObserverAdded = true;
      }
    }
    if (patch.customFields && Object.keys(patch.customFields).length > 0) {
      const current = await this.facts.customFieldsOf(tx, row.id);
      // Тип строки — привязка атрибутов (#432, Р8): запись значения
      // непривязанного атрибута — 422 `not_in_type`, очистка разрешена.
      const prepared = await this.customFields.prepareUpdate(
        {
          current,
          patch: patch.customFields,
          actor,
          target: { kind: 'process_type', id: row.typeId },
          ...(opts.formulaWrite ? { trusted: true } : {}),
          ...(opts.trustedFieldIds && opts.trustedFieldIds.size > 0
            ? { trustedFieldIds: opts.trustedFieldIds }
            : {}),
        },
        tx,
      );
      fieldChanges = prepared.changes;
      // Формульная ячейка руками не пишется (решение владельца по #660):
      // значение в атрибут со своей формулой или формулой типа — 422, формула
      // не «заменяется» значением. Пишет только формула (formulaWrite).
      if (!opts.formulaWrite && prepared.changes.length > 0) {
        const locked = await this.formulaCells.lockedFieldIds(
          tx,
          'task',
          row.id,
          prepared.changes.map((change) => change.fieldId),
        );
        if (locked.size > 0) {
          throw new DomainException(
            ErrorCode.FORMULA_CELL_LOCKED,
            'Formula cell value is computed by its formula',
            { fields: [...locked] },
            422,
          );
        }
      }
      if (prepared.changes.length > 0) data.customFields = prepared.next;
    }
    // Правило `minDate: 'today'` при ручной правке (#437, security): проверяем
    // только фактически изменённые непустые даты (неизменённые не блокируются).
    if (!opts.formulaWrite && (deadlineChanged || fieldChanges.length > 0)) {
      await assertChangedTaskDatesValid({
        catalog: this.catalog,
        typeId: row.typeId,
        creationBranchId: before.creationBranchId,
        deadlineChanged,
        nextDeadline: data.deadline,
        fieldChanges,
      });
    }
    // Формульная запись без фактических изменений не эмитит `task.updated`:
    // иначе пересчёт «значение не изменилось» запускал бы новую волну
    // пересчёта по кругу (шторм событий без роста глубины).
    if (opts.formulaWrite && fieldChanges.length === 0) return { customFieldChanges: [] };
    await this.repo.updateFields(tx, row.id, data);
    // При переносе задачи в другой проект переносим `time_entries.project_id`, чтобы дашборд не врал (#1454).
    if (projectChanged && typeof this.repo.syncTimeEntriesProject === 'function') {
      await this.repo.syncTimeEntriesProject(tx, row.id, data.projectId ?? null);
    }
    const after = await this.repo.findWithParticipants(row.id, tx);
    // При передаче задачи другому ответственному останавливаем открытый таймер прежнего (W3-20),
    // если он не остался соисполнителем.
    if (
      reassigned &&
      typeof tx.timeEntry?.findMany === 'function' &&
      !after.participants.some((p) => p.userId === before.assigneeId && p.role === 'coexecutor')
    ) {
      await stopOpenTimersForTaskUsers(
        tx,
        { eventBus: this.eventBus, projects: this.projects, alreadyLockedTask: true, hidden: true },
        row.id,
        [before.assigneeId],
        actor.id,
      );
    }
    await emitTaskFieldWriteEvents({
      tx,
      repo: this.repo,
      projects: this.projects,
      eventBus: this.eventBus,
      actorId: actor.id,
      row,
      before,
      after,
      patch,
      fields,
      fieldChanges,
      deadlineChanged,
      projectChanged,
      nodeReset,
      reassigned,
      delegatedObserverAdded,
      foreignWrite: opts.foreignWrite,
      formulaWrite: opts.formulaWrite,
      formulaDepth: opts.formulaDepth,
      lockResult,
      lockReason: opts.lockReason,
      effectiveSystemState: opts.effectiveSystemState,
    });
    return { customFieldChanges: fieldChanges };
  }

  /** Публикует `task.updated` после перестановки в стадии (#1452) или каскадного переноса (#557, #1965). */
  emitStageReorder(
    tx: TransactionClient,
    actor: Pick<AuthUser, 'id'>,
    taskId: string,
    stageId: string,
  ) {
    return emitTaskStageReorder(
      this.repo,
      this.projects,
      this.eventBus,
      tx,
      actor,
      taskId,
      stageId,
    );
  }

  emitCascadeNodeMove(
    tx: TransactionClient,
    actor: Pick<AuthUser, 'id'>,
    taskId: string,
    prevNodeId: string | null,
    nextNodeId: string | null,
  ) {
    return emitCascadeTaskNodeMove(
      this.repo,
      this.eventBus,
      tx,
      actor,
      taskId,
      prevNodeId,
      nextNodeId,
      this.projects,
    );
  }

  emitCascadePlaceMoveBatch(a: CascadePlaceBatchArgs) {
    return emitCascadeTaskPlaceMoveBatchFromArgs(this.repo, this.eventBus, a, this.projects);
  }
}
