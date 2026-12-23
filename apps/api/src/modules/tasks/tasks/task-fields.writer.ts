import { Inject, Injectable } from '@nestjs/common';
import {
  effectiveTaskCreationForm,
  ErrorCode,
  TASK_EVENTS,
  type AuthUser,
  type CustomFieldValue,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { audienceIds } from '../access/task-access.js';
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
import { assertPatchedDatesNotInPast, assertTaskRequiredFieldsKept } from './task-create.policy.js';
import { filterSecretProjectAudience } from './task-project-move.guard.js';
import { TaskFactsRepository } from './task-facts.repository.js';
import {
  assertFieldLocks,
  assertStageReadOnlyFields,
  lockValuesOf,
} from './task-field-locks.guard.js';
import { TasksRepository, type TaskFieldsPatch } from './tasks.repository.js';
import { buildTaskUpdatedPayload } from './task-updated-payload.helper.js';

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
    } = {},
  ): Promise<{ customFieldChanges: RegistryFieldChange[] }> {
    const reparent = patch.parentId !== undefined;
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
    const beforeLockValues = lockValuesOf(before);
    // Поля «только чтение» текущего статуса (#557, ADR-0037 п.4): ручная
    // правка заблокированных статусом полей запрещена (422 STAGE_FIELD_READ_ONLY).
    // Системная запись шагом маршрута (`stepWrite`) и формулами (`formulaWrite`) допустима.
    if (!opts.formulaWrite && !opts.stepWrite && typeof this.catalog.stagesByIds === 'function') {
      const [currentStage] = await this.catalog.stagesByIds([before.stageId]);
      assertStageReadOnlyFields(currentStage?.readOnlyFields, beforeLockValues, patch);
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
    if (patch.parentId) {
      if (await this.repo.isDescendant(tx, row.id, patch.parentId)) {
        throw new DomainException(ErrorCode.TASK_PARENT_CYCLE, 'Parent is a descendant');
      }
    }
    // Узел структуры (#467): валидна привязка только к ЭФФЕКТИВНОМУ проекту
    // патча. Совмещённый PATCH projectId+nodeId не должен валидировать узел
    // против старого проекта: иначе задача уезжает в проект B с узлом проекта
    // A (утечка агрегатов A и вечный 409 на удаление узла). Смена проекта
    // всегда обнуляет узел — перенос в узел отдельным действием после него.
    const projectChanged = patch.projectId !== undefined && patch.projectId !== row.projectId;
    const effectiveProjectId = patch.projectId !== undefined ? patch.projectId : row.projectId;
    let nodeReset = false;
    if (patch.nodeId !== undefined && patch.nodeId !== null) {
      if (!effectiveProjectId) {
        throw new DomainException(ErrorCode.PROJECT_NODE_INVALID, 'Node is not available', {
          nodeId: patch.nodeId,
        });
      }
      // Тот же advisory-лок, что у create/move/delete узла: удаление пустого
      // узла не должно гоняться с назначением задачи (висячий node_id).
      await this.projects.lockNodeStructure(tx, effectiveProjectId);
      await this.projects.assertNodeAllowed(effectiveProjectId, patch.nodeId);
    }
    if (projectChanged) nodeReset = true;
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
    let deadlineChanged = false;
    // Значения атрибутов читаются и пишутся под замком строки: параллельные
    // PATCH сливаются по ключам, а не перетирают карту целиком (#431).
    let fieldChanges: RegistryFieldChange[] = [];
    if (patch.priority !== undefined) data.priority = patch.priority as TaskFieldsPatch['priority'];
    for (const k of ['title', 'description', 'plannedMinutes', 'parentId', 'projectId'] as const) {
      if (patch[k] !== undefined) Object.assign(data, { [k]: patch[k] });
    }
    if (patch.nodeId !== undefined || nodeReset) data.nodeId = nodeReset ? null : patch.nodeId;
    if (patch.deadline !== undefined) {
      const next = patch.deadline ? new Date(patch.deadline) : null;
      // #1031: флаг однократного уведомления перевзводится только реальной
      // сменой срока. PATCH присылает deadline и при «просто сохранил»;
      // иначе сканер просрочки пришлёт то же уведомление повторно.
      deadlineChanged = (before.deadline?.toISOString() ?? null) !== (next?.toISOString() ?? null);
      data.deadline = next;
      if (deadlineChanged)
        Object.assign(data, { overdueNotifiedAt: null, deadlineSoonNotifiedAt: null });
    }
    const newAssigneeId =
      patch.assigneeId !== undefined && patch.assigneeId !== before.assigneeId
        ? patch.assigneeId
        : undefined;
    const reassigned = newAssigneeId !== undefined;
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
      const changedDates: Record<string, unknown> = {};
      for (const change of fieldChanges) {
        if (change.to !== null) changedDates[change.fieldId] = change.to;
      }
      if ((deadlineChanged && data.deadline) || Object.keys(changedDates).length > 0) {
        const type = await this.catalog.typeById(row.typeId);
        if (type) {
          assertPatchedDatesNotInPast(
            type,
            {
              ...(deadlineChanged && data.deadline
                ? { deadline: data.deadline.toISOString() }
                : {}),
              ...(Object.keys(changedDates).length > 0 ? { customFields: changedDates } : {}),
            },
            undefined,
            undefined,
            effectiveTaskCreationForm(type, before.creationBranchId),
          );
        }
      }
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
    // deadlineChanged посчитан ДО записи (флаг #1031, комментарий выше).
    // Актёр правки — в аудитории СВОЕЙ записи (#632); для секретного проекта
    // внешние наблюдатели исключаются через filterSecretProjectAudience.
    const audience = await filterSecretProjectAudience(
      this.projects,
      after.projectId,
      audienceIds(after, opts.foreignWrite ? [row.assigneeId] : [row.assigneeId, actor.id]),
      tx,
      opts.foreignWrite ? [] : [actor.id],
    );
    const base = { taskId: row.id, number: row.number, audience };
    const meta = { actorId: actor.id, aggregateType: 'task', aggregateId: row.id };
    if (reassigned) {
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.ASSIGNED,
        {
          ...base,
          title: after.title,
          projectId: after.projectId ?? null,
          assigneeId: after.assigneeId,
          previousAssigneeId: row.assigneeId,
        },
        meta,
      );
    }
    const changedKeys = fieldChanges.map((change) => `cf.${change.fieldId}`);
    // Правка закреплённого — маркер и причина в событии (#496, Р9): история
    // и аудит видят, кто и почему снял запрет; пересчёт формул на payload
    // без `customFieldChanges` ничего не делает.
    const eventFields = [...fields, ...changedKeys, ...(lockResult ? ['locks'] : [])];
    const parentChanged = row.parentId !== after.parentId;
    const parentAudience =
      parentChanged && after.parentId && typeof this.repo.parentAudienceIds === 'function'
        ? await this.repo.parentAudienceIds(tx, after.parentId)
        : [];
    const previousParentAudience =
      parentChanged && row.parentId && typeof this.repo.parentAudienceIds === 'function'
        ? await this.repo.parentAudienceIds(tx, row.parentId)
        : [];
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.UPDATED,
      {
        ...buildTaskUpdatedPayload({
          base,
          row,
          before,
          after,
          patch,
          eventFields,
          fieldChanges,
          deadlineChanged,
          projectChanged,
          nodeReset,
          formulaWrite: opts.formulaWrite,
          lockResult,
          lockReason: opts.lockReason,
        }),
        ...(parentAudience.length > 0 ? { parentAudience } : {}),
        ...(previousParentAudience.length > 0 ? { previousParentAudience } : {}),
      },
      meta,
    );
    return { customFieldChanges: fieldChanges };
  }

  /** Публикует `task.updated` после перестановки карточки внутри той же стадии канбана (#1452). */
  async emitStageReorder(
    tx: TransactionClient,
    actor: Pick<AuthUser, 'id'>,
    taskId: string,
    stageId: string,
  ): Promise<void> {
    const task = await this.repo.findWithParticipants(taskId, tx);
    const audience = await filterSecretProjectAudience(
      this.projects,
      task.projectId,
      audienceIds(task, [actor.id]),
      tx,
      [actor.id],
    );
    await this.eventBus.emit(
      tx,
      TASK_EVENTS.UPDATED,
      { taskId: task.id, number: task.number, audience, fields: ['stageOrder'], stageId },
      { actorId: actor.id, aggregateType: 'task', aggregateId: task.id },
    );
  }

  /** Публикует `task.updated` для подзадачи после каскадного переноса папки (#557). */
  emitCascadeNodeMove(
    tx: TransactionClient,
    actor: Pick<AuthUser, 'id'>,
    taskId: string,
    previousNodeId: string | null,
    nextNodeId: string | null,
  ): Promise<void> {
    return emitCascadeTaskNodeMove(
      this.repo,
      this.eventBus,
      tx,
      actor,
      taskId,
      previousNodeId,
      nextNodeId,
    );
  }
}
