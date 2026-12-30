/* eslint-disable nodus-internal/max-lines-warn -- формулы ячеек задачи, пересчёт и movePreview в одном сервисе (#632, #1961) */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  customFieldKey,
  ErrorCode,
  fieldLocksAfterChange,
  fieldLocksOf,
  lockActorOf,
  lockDenialOf,
  type AuthUser,
  type FormulaMovePreviewResponse,
  type FormulaNode,
  type FormulaResponse,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  FORMULA_CELLS,
  type FormulaCellRef,
  type FormulaCells,
} from '../../custom-fields/ports/formula-cells.port.js';
import {
  RECORD_VALUES_READER,
  type RecordValuesReader,
} from '../../custom-fields/ports/record-values.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { actorRoles, buildTaskAccessOptions, taskAccess } from '../access/task-access.js';
import { TaskProjectRights } from '../access/task-project-rights.js';
import { TaskFieldsWriter } from './task-fields.writer.js';
import { assertMovePreviewProjectAccess } from './task-formula-move.helper.js';
import { TaskFormulaRecalcService } from './task-formula-recalc.service.js';
import { TasksQueryService } from './tasks-query.service.js';
import { TasksRepository } from './tasks.repository.js';

/** Потолок поддерева в move-preview (#632): диалог подтверждения — про
 *  «что изменится», а не про пересчёт тысяч задач. */
const PREVIEW_TASKS_LIMIT = 100;

/** Потолок синхронного пересчёта в tx PATCH (#632): заодно и диспэтчер
 *  обработчика — массовый каскад не должен удлинять транзакцию пользователя. */
const SYNC_RECALC_LIMIT = 20;

/**
 * Формула ячейки задачи (#632, Р10): мутации живут у владельца хоста (I3).
 * Порт `FORMULA_CELLS` проверяет формулу и хранит её, значение пишет штатный
 * writer задачи (Р4) — событие `task.updated.customFieldChanges` уезжает
 * обычным путём, а `custom_field.formula_changed` (O4) — адресно участникам.
 * Право — canEdit задачи, как у правки полей. Dry-run переноса
 * (`movePreview`, Р10) — чтение: формулы считаются «как после переноса»
 * портом, в БД не пишется ничего.
 */
@Injectable()
export class TaskFormulaService {
  private readonly log = new Logger(TaskFormulaService.name);

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly query: TasksQueryService,
    private readonly repo: TasksRepository,
    private readonly writer: TaskFieldsWriter,
    private readonly projectRights: TaskProjectRights,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    @Inject(RECORD_VALUES_READER) private readonly records: RecordValuesReader,
    private readonly recalcWriter: TaskFormulaRecalcService,
    @Optional() @Inject(PROCESS_CATALOG_READER) private readonly catalog?: ProcessCatalogReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Эффективная формула ячейки для редактора: смотреть может любой зритель. */
  async read(user: AuthUser, taskId: string, fieldId: string): Promise<FormulaResponse> {
    await this.query.visibleRow(user, taskId);
    return this.cells.read('task', taskId, fieldId);
  }

  /** Поставить/заменить свою формулу: проверка → запись → значение. */
  async save(
    user: AuthUser,
    taskId: string,
    fieldId: string,
    ast: FormulaNode,
    lockReason?: string,
  ): Promise<FormulaResponse> {
    const row = await this.requireEdit(user, taskId, 'customFields');
    return this.txRunner.run(async (tx) => {
      // Порядок замков как у PATCH задачи: строка → ячейки. Иначе
      // параллельные «правка значения» и «поставить формулу» берут строки в
      // разном порядке и ловят 40P01 (как уже сделано у письма).
      await this.repo.lock(tx, taskId);
      // Блокировка поля на текущей стадии (#557): формула ячейки не должна обходить `readOnlyFields`.
      await this.assertStageFieldMutable(tx, taskId, row.stageId, fieldId);
      // Формула руками — ручная правка (#496, Р4): закреплённая ячейка
      // требует причины, иначе 422 `FIELD_LOCKED` (не только в UI — I8).
      await this.assertFormulaLock(tx, taskId, row.creatorId, user, fieldId, lockReason);
      const outcome = await this.cells.save(tx, {
        hostKind: 'task',
        hostId: taskId,
        fieldId,
        ast,
        actorId: user.id,
        actor: user,
      });
      await this.writer.apply(
        tx,
        user,
        row,
        { customFields: { [fieldId]: outcome.value } },
        ['customFields'],
        { formulaWrite: true },
      );
      await this.recalcWriter.emitChanged(tx, user.id, taskId, fieldId, outcome.error !== null);
      return { ast, origin: 'own' as const };
    });
  }

  /** Снять формулу (#660): вычисленное формулой значение очищается — ячейка
   *  пуста или под формулой типа/вида («снимок» больше не остаётся:
   *  иначе он подавлял бы формулу типа, а без неё висел бы значением
   *  без источника). */
  async remove(
    user: AuthUser,
    taskId: string,
    fieldId: string,
    lockReason?: string,
  ): Promise<void> {
    const row = await this.requireEdit(user, taskId, 'customFields');
    await this.txRunner.run(async (tx) => {
      // Снятие формулы тоже меняет закреплённое значение — под тем же
      // замком и в том же порядке захвата, что PATCH (строка → ячейки).
      await this.repo.lock(tx, taskId);
      // Снятие формулы меняет значение — на read-only стадии запрещено так же, как PATCH (#557).
      await this.assertStageFieldMutable(tx, taskId, row.stageId, fieldId);
      await this.assertFormulaLock(tx, taskId, row.creatorId, user, fieldId, lockReason);
      // #658: снятие идемпотентно — нет ячейки, нет ни очистки значения,
      // ни второго события (адресное formula_changed шлём только по факту).
      if ((await this.cells.depthOf('task', taskId, fieldId, tx)) === null) return;
      await this.cells.remove(tx, { hostKind: 'task', hostId: taskId, fieldId });
      await this.writer.apply(
        tx,
        user,
        row,
        { customFields: { [fieldId]: null } },
        ['customFields'],
        { formulaWrite: true },
      );
      // BIZ-08: если под снятой своей формулой лежит формула привязки типа — сразу материализуем её.
      await this.recalcWriter.materializeBindings?.(tx, user.id, taskId, {
        placeId: row.typeId,
        includeActor: true,
      });
      await this.recalcWriter.emitChanged(tx, user.id, taskId, fieldId, false);
    });
  }

  /**
   * Запрещает запись/снятие формулы по полю из `readOnlyFields` текущей стадии (#557):
   * перечитывает актуальную стадию после `FOR UPDATE` (защита от TOCTOU).
   */
  private async assertStageFieldMutable(
    tx: TransactionClient,
    taskId: string,
    fallbackStageId: string,
    fieldId: string,
  ): Promise<void> {
    if (!this.catalog) return;
    const fresh =
      typeof this.repo.findWithParticipants === 'function'
        ? await this.repo.findWithParticipants(taskId, tx)
        : null;
    const stageId = fresh?.stageId ?? fallbackStageId;
    const stage =
      typeof this.catalog.findLiveStage === 'function'
        ? await this.catalog.findLiveStage(stageId, tx)
        : (await this.catalog.stagesByIds([stageId]))[0];
    const key = customFieldKey(fieldId);
    if (stage?.readOnlyFields?.includes(key)) {
      throw new DomainException(
        ErrorCode.STAGE_FIELD_READ_ONLY,
        'Field is read-only on the current stage',
        { fields: [key] },
      );
    }
  }

  /**
   * Dry-run переноса задачи в папку структуры (#632, Р10; `nodeId=null` —
   * вынос из папки): какие формульные значения изменятся. Ничего не пишет.
   *
   * Сравнивается ПОДДЕРЕВО задачи (≤ `PREVIEW_TASKS_LIMIT`): формула ребёнка
   * может читать родителя и его папку, поэтому смена места корня двигает и
   * значения потомков. Невидимые актору задачи в диалог не попадают (Р7) —
   * ни значения, ни подписи. Узел проверяется теми же правилами, что перенос:
   * существует и принадлежит проекту задачи, иначе 404 без оракула.
   */
  async movePreview(
    user: AuthUser,
    taskId: string,
    nodeId: string | null,
  ): Promise<FormulaMovePreviewResponse> {
    const row = await this.requireEdit(user, taskId);
    await assertMovePreviewProjectAccess(this.projects, user, row.projectId, nodeId);
    if (nodeId !== null) {
      if (!row.projectId) {
        throw DomainException.notFound('Node not found', { nodeId });
      }
      const node = await this.records.record('node', nodeId);
      // Чужой/несуществующий узел неотличимы: перенос всё равно запрещён.
      if (!node || node.projectId !== row.projectId) {
        throw DomainException.notFound('Node not found', { nodeId });
      }
    }
    const allSubtree = await this.query.subtreeIds(taskId);
    const subtree = allSubtree.slice(0, PREVIEW_TASKS_LIMIT);
    const visible = await this.query.visibleIdsAmong(user, subtree);
    const override = { taskNode: { [taskId]: nodeId } };
    // Задача меняет папку — у СТАРОЙ и НОВОЙ папки меняется выборка «задачи
    // папки»: их формулы пересчитываются реальным переносом, значит и дифф
    // должен их показать (иначе окно обещает не то, что произойдёт).
    // Текущая папка тоже должна принадлежать проекту задачи: аномальный
    // nodeId из чужих данных не должен раскрывать имя/значения чужой папки.
    const currentNode = row.nodeId ? await this.records.record('node', row.nodeId) : null;
    const currentNodeId =
      row.nodeId && currentNode?.projectId === row.projectId ? row.nodeId : null;
    const nodeIds = [...new Set([currentNodeId, nodeId].filter((id): id is string => id !== null))];
    const [taskChanges, nodeChanges] = await Promise.all([
      this.cells.preview('task', visible, override),
      nodeIds.length > 0 ? this.cells.preview('node', nodeIds, override) : Promise.resolve([]),
    ]);
    return {
      changes: [...taskChanges, ...nodeChanges],
      ...(allSubtree.length > PREVIEW_TASKS_LIMIT ? { truncated: true } : {}),
    };
  }

  /**
   * Синхронный пересчёт СВОИХ ячеек задачи в транзакции PATCH (#632):
   * ответ мутации обязан нести свежие формульные значения — асинхронный
   * обработчик опаздывает на цикл диспетчера (outbox-поллинг), и карточка
   * автора «отстаёт на шаг» (правка N показывает результат правки N-1).
   * Пересчитываются только ячейки ЭТОЙ задачи; чужие хосты — диспетчеру
   * (их строки пишет их модуль, I3). Свыше `SYNC_RECALC_LIMIT` ячеек —
   * пропускаем: каскад догонит диспетчер, tx пользователя не удлиняем.
   */
  async recalcOwnAfterValuesChange(
    tx: TransactionClient,
    actorId: string | null,
    taskId: string,
    fieldIds: readonly string[],
    opts?: { effectiveSystemState?: string },
  ): Promise<void> {
    const numbers: number[] = [];
    let sourceDepth = 0;
    for (const fieldId of fieldIds) {
      const number = await this.cells.numberByDefinitionId(fieldId, tx);
      if (number === null) continue;
      numbers.push(number);
      const depth = await this.cells.depthOf('task', taskId, fieldId, tx);
      if (depth !== null) sourceDepth = Math.max(sourceDepth, depth);
    }
    if (numbers.length === 0) return;
    const dependent = await this.cells.dependentCellsByValues('task', taskId, numbers, tx);
    const mine = dependent.filter((cell) => cell.hostKind === 'task' && cell.hostId === taskId);
    const own = await this.cells.cellsForHost('task', taskId, tx);
    const seen = new Set(mine.map((cell) => cell.cellId));
    const all = [...mine, ...own.filter((cell) => !seen.has(cell.cellId))];
    if (all.length > 0 && all.length <= SYNC_RECALC_LIMIT) {
      await this.recalcOwn(tx, actorId, taskId, all, sourceDepth + 1, {
        includeActor: true,
        ...(opts?.effectiveSystemState ? { effectiveSystemState: opts.effectiveSystemState } : {}),
      });
    }
    // BIZ-08: синхронная материализация формул привязки типа в той же транзакции PATCH.
    await this.recalcWriter.materializeBindings?.(tx, actorId, taskId, {
      includeActor: true,
      depth: sourceDepth + 1,
      ...(opts?.effectiveSystemState ? { effectiveSystemState: opts.effectiveSystemState } : {}),
    });
  }

  /**
   * Пересчёт ячеек задачи после изменения значений (Р4): общая точка.
   * `includeActorForOwnHost` — только для входов «запись = та, что правил
   * актёр» (task.updated/связи своей записи, синхронный пересчёт PATCH):
   * каскадные входы (значения проекта/письма, чужие хосты, смена компании)
   * актёра-триггера в аудиторию чужих задач не добавляют (security #632).
   */
  async recalcCells(
    tx: TransactionClient,
    actorId: string | null,
    taskId: string,
    numbers: readonly number[],
    depth: number,
    opts: { includeActorForOwnHost?: boolean; onlyDependentOwn?: boolean } = {},
  ): Promise<void> {
    // Свои ячейки (I3): значение пишется только в строку своего хоста.
    const dependent =
      numbers.length > 0
        ? await this.cells.dependentCellsByValues('task', taskId, numbers, tx)
        : [];
    const mine = dependent.filter((cell) => cell.hostKind === 'task' && cell.hostId === taskId);
    let all: FormulaCellRef[];
    if (opts.onlyDependentOwn && numbers.length > 0) {
      all = mine;
    } else {
      const own = await this.cells.cellsForHost('task', taskId, tx);
      const seen = new Set(mine.map((cell) => cell.cellId));
      all = [...mine, ...own.filter((cell) => !seen.has(cell.cellId))];
    }
    if (all.length > 0)
      await this.recalcOwn(tx, actorId, taskId, all, depth, {
        includeActor: opts.includeActorForOwnHost === true,
      });
    // BIZ-08: материализуем формулы привязки задачи после изменения её полей/контекста.
    await this.recalcWriter.materializeBindings?.(tx, actorId, taskId, {
      includeActor: opts.includeActorForOwnHost === true,
      depth,
    });
    // Зависимые задачи ТОГО ЖЕ модуля (формула ребёнка «Родитель · Поле»,
    // системные поля родителя): их строки пишет tasks — I3 не нарушается.
    // Глубина та же, что у своих: обработчик следующего события сам добавит
    // шаг, иначе каскад растёт на +2 за хоп и ложно упирается в `cycle`.
    const foreign = dependent.filter((cell) => cell.hostKind === 'task' && cell.hostId !== taskId);
    const linked = [
      ...(await this.cells.dependentCellsByDepKey(`system:task:${taskId}`, tx)),
      ...(await this.cells.dependentCellsByDepKey(`parent:task:${taskId}`, tx)),
    ].filter((cell) => cell.hostKind === 'task' && cell.hostId !== taskId);
    await this.recalcWriter.recalcForeign(tx, actorId, [...foreign, ...linked], depth);
  }

  /** Материализация формул привязки задачи (для обработчиков событий, BIZ-08). */
  materializeBindings(
    tx: TransactionClient,
    actorId: string | null,
    taskId: string,
    opts?: { placeId?: string | null; includeActor?: boolean; depth?: number },
  ): Promise<void> {
    return this.recalcWriter.materializeBindings?.(tx, actorId, taskId, opts) ?? Promise.resolve();
  }

  /** Пересчёт своих ячеек — писатель пересчёта (I5). */
  private recalcOwn(
    tx: TransactionClient,
    actorId: string | null,
    taskId: string,
    cells: readonly FormulaCellRef[],
    depth: number,
    opts: { includeActor?: boolean; effectiveSystemState?: string } = {},
  ): Promise<void> {
    return this.recalcWriter.recalcOwn(tx, actorId, taskId, cells, depth, opts);
  }

  /**
   * Замок ячейки перед правкой формулы (#496, Р4): закреплённый атрибут
   * меняет только постановщик/`task.manage_any` или право `task.edit_locked`
   * — с причиной 3..500; успех пишет `lastChange` в той же транзакции.
   */
  private async assertFormulaLock(
    tx: TransactionClient,
    taskId: string,
    creatorId: string,
    user: AuthUser,
    fieldId: string,
    reason?: string,
  ): Promise<void> {
    const task = await this.repo.findWithParticipants(taskId, tx);
    const locks = fieldLocksOf(task.fieldLocks);
    const key = customFieldKey(fieldId);
    const denial = lockDenialOf(locks, [key], lockActorOf(user, creatorId), reason);
    if (denial) {
      throw new DomainException(ErrorCode.FIELD_LOCKED, 'Field is locked', denial, 422);
    }
    if (locks[key] === undefined) return;
    const next = fieldLocksAfterChange(locks, [key], {
      at: new Date().toISOString(),
      by: user.id,
      reason: reason ?? '',
    });
    if (next !== locks) await this.repo.updateFields(tx, taskId, { fieldLocks: next });
  }

  /** Право правки задачи: `'core'` (перенос/movePreview) требует `canEdit`,
   *  `'customFields'` (формулы кастомных атрибутов) допускает также `canEditCustomFields` (#1961). */
  private async requireEdit(
    user: AuthUser,
    taskId: string,
    mode: 'core' | 'customFields' = 'core',
  ) {
    const viewer =
      typeof this.query.viewer === 'function' ? await this.query.viewer(user) : undefined;
    const row = await this.query.visibleRow(user, taskId, undefined, viewer);
    const roles = await this.projectRights.supplement(
      actorRoles(row, user.id),
      user.id,
      row.projectId,
    );
    const opts =
      typeof this.projectRights.accessOptions === 'function'
        ? await this.projectRights.accessOptions(user, row, viewer)
        : buildTaskAccessOptions(row, viewer);
    const access = taskAccess(roles, user.permissions, opts);
    const allowed = mode === 'core' ? access.canEdit : access.canEdit || access.canEditCustomFields;
    if (!allowed) {
      throw DomainException.forbidden('Task edit not allowed');
    }
    return row;
  }
}
