/* eslint-disable nodus-internal/max-lines-warn -- пересчёт своих/чужих формул и материализация формул типа под SAVEPOINT (#632, BIZ-08, #2038) */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { CustomFieldValue, FormulaHostKind } from '@nodus/contracts';
import { CUSTOM_FIELD_EVENTS, FORMULA_LIMITS } from '@nodus/contracts';

import { isTransientPgError, withSavepoint } from '../../../core/database/savepoint.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  FORMULA_CELLS,
  type FormulaCellRef,
  type FormulaCells,
  type FormulaRecalcOutcome,
} from '../../custom-fields/ports/formula-cells.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { TaskFieldsWriter } from './task-fields.writer.js';
import { filterActiveTaskAudience } from './task-project-move.guard.js';
import { TasksRepository } from './tasks.repository.js';

/**
 * Писатель пересчёта формул задач (#632, Р4/Р8): значение материализует
 * штатный writer задачи (`formulaWrite`), адресное `formula_changed` — при
 * смене наличия ошибки (O4). Вынесено из TaskFormulaService ради лимита
 * строк файла (I5); права и жизненный цикл формулы — в TaskFormulaService.
 */
@Injectable()
export class TaskFormulaRecalcService {
  private readonly log = new Logger(TaskFormulaRecalcService.name);

  constructor(
    private readonly repo: TasksRepository,
    private readonly writer: TaskFieldsWriter,
    private readonly eventBus: EventBus,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** Пересчёт набора своих ячеек: значение → writer, ошибка → событие (O4). */
  async recalcOwn(
    tx: TransactionClient,
    actorId: string | null,
    taskId: string,
    cells: readonly {
      cellId: string;
      hostKind: FormulaHostKind;
      hostId: string;
      fieldId: string;
    }[],
    depth: number,
    opts: { includeActor?: boolean; effectiveSystemState?: string } = {},
  ): Promise<void> {
    const row0 = await this.liveRowOrNull(tx, taskId);
    if (!row0) return;
    // Замок строки до ячеек: тот же порядок, что у PATCH задачи (хост →
    // формула), иначе конкурентная правка значения даёт 40P01. Строка для
    // события перечитывается ПОД замком: снимок до лока нёс устаревшие
    // идентификационные поля (assigneeId аудитории).
    await this.repo.lock(tx, taskId);
    const row = await this.liveRowOrNull(tx, taskId);
    if (!row) return;
    const actor = { id: actorId ?? row.creatorId, permissions: [] as string[] };
    const patch: Record<string, CustomFieldValue | null> = {};
    const changedCells: Array<{ fieldId: string; value: CustomFieldValue | null }> = [];
    const errorChanges: Array<{ fieldId: string; hasError: boolean }> = [];
    for (const cell of cells) {
      const outcome = await this.recalcOrNull(tx, cell, depth);
      if (!outcome) continue;
      // При `cycle` очищаем материализованное значение и шлём `FORMULA_CHANGED`,
      // не глотая смену из-за `silent: true`.
      if (outcome.silent && outcome.error?.code !== 'cycle') continue;
      if (outcome.changed) {
        patch[cell.fieldId] = outcome.value;
        changedCells.push({ fieldId: cell.fieldId, value: outcome.value });
      }
      if (outcome.errorChanged) {
        errorChanges.push({ fieldId: cell.fieldId, hasError: outcome.error !== null });
      }
    }
    const failedFields = await this.applyBatchWithFallback(
      tx,
      actor,
      row,
      taskId,
      patch,
      changedCells,
      {
        formulaWrite: true,
        foreignWrite: opts.includeActor !== true,
        ...(opts.effectiveSystemState ? { effectiveSystemState: opts.effectiveSystemState } : {}),
      },
    );
    for (const change of errorChanges) {
      if (failedFields.has(change.fieldId)) continue;
      await this.emitChanged(tx, actorId, taskId, change.fieldId, change.hasError, {
        includeActor: opts.includeActor === true,
        ...(opts.effectiveSystemState ? { effectiveSystemState: opts.effectiveSystemState } : {}),
      });
    }
  }

  /**
   * Зависимые задачи модуля: их значения пишет tasks, не custom-fields (I3).
   * Актёр-триггер в аудиторию чужих записей НЕ добавляется (security #632):
   * он может не видеть приёмник (конфиденциальная подзадача) — события
   * уходят только настоящей аудитории записи.
   */
  async recalcForeign(
    tx: TransactionClient,
    actorId: string | null,
    cells: readonly {
      cellId: string;
      hostKind: FormulaHostKind;
      hostId: string;
      fieldId: string;
    }[],
    depth: number,
  ): Promise<void> {
    const seen = new Set<string>();
    const byHost = new Map<string, FormulaCellRef[]>();
    for (const cell of cells) {
      if (seen.has(cell.cellId)) continue;
      seen.add(cell.cellId);
      const list = byHost.get(cell.hostId) ?? [];
      list.push(cell);
      byHost.set(cell.hostId, list);
    }
    // Все хосты-получатели блокируются в стабильном порядке (сортировка id):
    // два обработчика с разным порядком строк иначе дают 40P01.
    const hostIds = [...byHost.keys()].sort();
    for (const hostId of hostIds) await this.repo.lock(tx, hostId);
    for (const hostId of hostIds) {
      const row = await this.liveRowOrNull(tx, hostId);
      if (!row) continue;
      const actor = { id: actorId ?? row.creatorId, permissions: [] as string[] };
      const patch: Record<string, CustomFieldValue | null> = {};
      const changedCells: Array<{ fieldId: string; value: CustomFieldValue | null }> = [];
      const errorChanges: Array<{ fieldId: string; hasError: boolean }> = [];
      for (const cell of byHost.get(hostId) ?? []) {
        const outcome = await this.recalcOrNull(tx, cell, depth);
        if (!outcome) continue;
        if (outcome.silent && outcome.error?.code !== 'cycle') continue;
        if (outcome.changed) {
          patch[cell.fieldId] = outcome.value;
          changedCells.push({ fieldId: cell.fieldId, value: outcome.value });
        }
        if (outcome.errorChanged) {
          errorChanges.push({ fieldId: cell.fieldId, hasError: outcome.error !== null });
        }
      }
      const failedFields = await this.applyBatchWithFallback(
        tx,
        actor,
        row,
        hostId,
        patch,
        changedCells,
        { formulaWrite: true, foreignWrite: true },
      );
      for (const change of errorChanges) {
        if (failedFields.has(change.fieldId)) continue;
        await this.emitChanged(tx, actorId, hostId, change.fieldId, change.hasError, {
          includeActor: false,
        });
      }
    }
  }

  /**
   * Записывает изменившиеся значения хоста одним батчем (1 UPDATE + 1 событие вместо K);
   * при ошибке батча изолирует сбойную ячейку поштучно под SAVEPOINT, пробрасывая
   * транзиентные ошибки блокировок PG (`40P01`/`55P03`) наверх для ретрая.
   */
  private async applyBatchWithFallback(
    tx: TransactionClient,
    actor: { id: string; permissions: string[] },
    row: NonNullable<Awaited<ReturnType<TaskFormulaRecalcService['liveRowOrNull']>>>,
    taskId: string,
    patch: Record<string, CustomFieldValue | null>,
    changedCells: readonly { fieldId: string; value: CustomFieldValue | null }[],
    writeOpts: { formulaWrite: boolean; foreignWrite: boolean; effectiveSystemState?: string },
  ): Promise<Set<string>> {
    const failed = new Set<string>();
    if (changedCells.length === 0) return failed;
    try {
      await withSavepoint(tx, `tf_batch_${taskId.slice(0, 8)}`, () =>
        this.writer.apply(tx, actor, row, { customFields: patch }, ['customFields'], writeOpts),
      );
      return failed;
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      if (changedCells.length === 1) {
        failed.add(changedCells[0]!.fieldId);
        this.log.warn(
          `Формула задачи ${taskId}/${changedCells[0]!.fieldId} не записана: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return failed;
      }
    }
    // Если батч из ≥2 ячеек упал — применяем по одной под SAVEPOINT, чтобы сбойная не блокировала остальных.
    for (const item of changedCells) {
      try {
        await withSavepoint(tx, `tf_${item.fieldId.slice(0, 8)}`, () =>
          this.writer.apply(
            tx,
            actor,
            row,
            { customFields: { [item.fieldId]: item.value } },
            ['customFields'],
            writeOpts,
          ),
        );
      } catch (error) {
        if (isTransientPgError(error)) throw error;
        failed.add(item.fieldId);
        this.log.warn(
          `Формула задачи ${taskId}/${item.fieldId} не записана: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return failed;
  }

  /**
   * Материализация формул привязки (`field_bindings.default_formula`) задачи
   * в `tasks.custom_fields` (BIZ-08): вычисляется в системном контексте и
   * записывается штатным writer'ом внутри SAVEPOINT (идемпотентно).
   */
  async materializeBindings(
    tx: TransactionClient,
    actorId: string | null,
    taskId: string,
    opts: {
      placeId?: string | null;
      includeActor?: boolean;
      depth?: number;
      effectiveSystemState?: string;
    } = {},
  ): Promise<void> {
    if (!this.cells.computeBindingValues) return;
    const depth = opts.depth ?? 1;
    // Защита от бесконечного каскада `defaultFormula` (W3-03).
    if (depth > FORMULA_LIMITS.cascadeDepth) {
      this.log.warn(`Прерван каскад формул привязки задачи ${taskId}: глубина ${depth}`);
      return;
    }
    const row0 = await this.liveRowOrNull(tx, taskId);
    if (!row0) return;
    await this.repo.lock(tx, taskId);
    const row = await this.liveRowOrNull(tx, taskId);
    if (!row) return;
    let computed;
    try {
      computed = await withSavepoint(tx, `tbc_${taskId.slice(0, 8)}`, () =>
        this.cells.computeBindingValues!(tx, 'task', taskId, {
          placeId: opts.placeId ?? row.typeId,
        }),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.log.warn(
        `Формулы типа задачи ${taskId} не вычислены: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return;
    }
    if (computed.changedFields.length === 0) return;
    const actor = { id: actorId ?? row.creatorId, permissions: [] as string[] };
    try {
      await withSavepoint(tx, `tbf_${taskId.slice(0, 8)}`, () =>
        this.writer.apply(tx, actor, row, { customFields: computed.values }, ['customFields'], {
          formulaWrite: true,
          formulaDepth: depth,
          foreignWrite: opts.includeActor !== true,
          ...(opts.effectiveSystemState ? { effectiveSystemState: opts.effectiveSystemState } : {}),
        }),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.log.warn(
        `Формулы типа задачи ${taskId} не записаны: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * Пересчёт ячейки с изоляцией сбоя внутри SAVEPOINT (W10-01): падение SQL внутри
   * `cells.recalc` не переводит транзакцию партии в `25P02`, а транзиентные ошибки
   * блокировки (`40P01`/`55P03`) пробрасываются наверх для ретрая.
   */
  private async recalcOrNull(
    tx: TransactionClient,
    cell: FormulaCellRef,
    depth: number,
  ): Promise<FormulaRecalcOutcome | null> {
    try {
      return await withSavepoint(tx, `tfr_${cell.fieldId.slice(0, 8)}`, () =>
        this.cells.recalc(tx, cell, depth),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.log.warn(
        `Формула задачи ${cell.hostId}/${cell.fieldId} не пересчитана: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /** Живая задача или null внутри SAVEPOINT: сбой SQL не отравляет `tx` (`25P02`). */
  private async liveRowOrNull(tx: TransactionClient, taskId: string) {
    try {
      return await withSavepoint(tx, `tfl_${taskId.slice(0, 8)}`, () =>
        this.repo.findWithParticipants(taskId, tx),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.log.warn(`Формулы задачи ${taskId}: запись исчезла до пересчёта`);
      return null;
    }
  }

  /** Адресное событие формулы (O4): без значений, только состояние ошибки.
   *  `includeActor=false` — каскадный пересчёт чужой записи: актёр-триггер
   *  в аудиторию не попадает (security #632). */
  async emitChanged(
    tx: TransactionClient,
    actorId: string | null,
    taskId: string,
    fieldId: string,
    hasError: boolean,
    opts: { includeActor?: boolean; effectiveSystemState?: string } = {},
  ): Promise<void> {
    const after = await this.liveRowOrNull(tx, taskId);
    // Задачу удалили, пока шёл пересчёт: адресата у события больше нет.
    if (!after) return;
    const rawAudience = audienceIds(
      after,
      opts.includeActor === false || actorId === null ? [] : [actorId],
    );
    const audienceTask = opts.effectiveSystemState
      ? { ...after, systemState: opts.effectiveSystemState }
      : after;
    const audience = await filterActiveTaskAudience(this.projects, audienceTask, rawAudience, tx);
    await this.eventBus.emit(
      tx,
      CUSTOM_FIELD_EVENTS.FORMULA_CHANGED,
      {
        hostKind: 'task' satisfies FormulaHostKind,
        hostId: taskId,
        fieldId,
        hasError,
        audience,
      },
      { actorId: actorId ?? undefined, aggregateType: 'task', aggregateId: taskId },
    );
  }
}
