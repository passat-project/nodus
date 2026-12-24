import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  CUSTOM_FIELD_EVENTS,
  customFieldDefinitionChangedPayloadSchema,
  TASK_EVENTS,
  taskUpdatedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { TaskFormulaService } from '../tasks/task-formula.service.js';
import {
  recalcNodeTaskConsumers,
  recalcSubtaskParents,
  recalcTaskHosts,
  taskHosts,
} from './formula-source.helpers.js';
import { TaskFormulaRegistryRunner } from './formula-registry-source.handler.js';
import { TaskFormulaRecalcQueue } from './task-formula-recalc.queue.js';

/**
 * Пересчёт формул задач по зависимостям (#632, Р4/Р8). Триггеры:
 * - `task.updated` — значения атрибутов (`customFieldChanges`), системные
 *   поля и место задачи (родитель/проект/узел): пересчитываются ячейки
 *   задачи, зависимые от её значений и агрегаты старого/нового родителя;
 * - `custom_field.definition_changed` — значение компании (`company:<n>`)
 *   и удаление атрибута (`attr_number = N`, Р13) — массовый пересчёт.
 *
 * Глубина волны: источник-ячейка задаёт глубину (аккумулятор recalc_depth),
 * ручная правка — 1; превышение лимита ставит `cycle` и останавливает волну.
 * Порог sync/queue: ≤ 20 ячеек — синхронно в обработчике; больше — очередь
 * `formulas-recalc-tasks` (партии, at-least-once outbox).
 */
@Injectable()
export class TaskFormulaRecalcHandler {
  static readonly eventType = TASK_EVENTS.UPDATED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly registryRunner?: TaskFormulaRegistryRunner,
  ) {
    this.logger.setContext(TaskFormulaRecalcHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = taskUpdatedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const changes = payload.customFieldChanges ?? [];
    const runTx = <T>(
      fn: (
        tx: Parameters<TransactionRunner['run']>[0] extends (tx: infer C) => unknown ? C : never,
      ) => Promise<T>,
    ) =>
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable(fn)
        : this.txRunner.run(fn);
    await AutomationContext.runWithEventVia(event.payload, () =>
      runTx(async (tx) => {
        const numbers: number[] = [];
        // Учитываем переданную глубину каскада (в т.ч. от `defaultFormula`, W3-03).
        let sourceDepth = typeof payload.formulaDepth === 'number' ? payload.formulaDepth : 0;
        for (const change of changes) {
          const number = await this.cells.numberByDefinitionId(change.fieldId, tx);
          if (number === null) continue;
          numbers.push(number);
          const depth = await this.cells.depthOf('task', payload.taskId, change.fieldId, tx);
          if (depth !== null) sourceDepth = Math.max(sourceDepth, depth);
        }
        this.logger.debug({ taskId: payload.taskId, numbers }, 'Пересчёт формул задачи');
        await this.formulas.recalcCells(
          tx,
          event.actorId ?? null,
          payload.taskId,
          numbers,
          sourceDepth + 1,
          // Человеческая правка — актёр в аудитории своей записи; каскадная
          // запись (formulaWrite) могла прийти для ЧУЖОГО хоста с исходным
          // актёром в meta — второй хоп не «отмывает» его в аудиторию
          // (security #632); при `formulaWrite` на том же хосте пересчитываем
          // только зависимые ячейки, чтобы независимые формулы не накручивали глубину.
          {
            includeActorForOwnHost: parsed.data.formulaWrite !== true,
            ...(parsed.data.formulaWrite === true ? { onlyDependentOwn: true } : {}),
          },
        );
        // Перепривязка (#632): состав подзадач сменился у старого и нового
        // родителя — их формулы-агрегаты пересчитываются (ручная правка — 1).
        // Место задачи (проект/узел) закрывает модуль проектов своими хостами.
        await recalcSubtaskParents(this.formulas, this.cells, tx, event.actorId ?? null, [
          payload.parentId,
          payload.previousParentId,
        ]);
        // Задача вошла/вышла из папки: агрегаты «задачи папки» у соседей.
        await recalcNodeTaskConsumers(this.formulas, this.cells, tx, event.actorId ?? null, [
          payload.nodeId,
          payload.previousNodeId,
        ]);
        // Смена проекта или грифа `confidential` меняет видимость ref-источника:
        // потребители значений задачи пересчитываются, чтобы не держать устаревшие данные.
        const projectMoved =
          payload.projectId !== undefined &&
          payload.previousProjectId !== undefined &&
          payload.projectId !== payload.previousProjectId;
        const confidentialityChanged = payload.fields.includes('confidential');
        if (projectMoved || confidentialityChanged) {
          const refs = [
            ...(await this.cells.dependentCellsByDepPrefix(`v:task:${payload.taskId}:`, tx)),
            ...(await this.cells.dependentCellsByDepKey(`system:task:${payload.taskId}`, tx)),
          ];
          await recalcTaskHosts(
            this.formulas,
            tx,
            event.actorId ?? null,
            taskHosts(refs).filter((hostId) => hostId !== payload.taskId),
            1,
          );
        }
      }),
    );
    const projectMoved =
      payload.projectId !== undefined &&
      payload.previousProjectId !== undefined &&
      payload.projectId !== payload.previousProjectId;
    if (projectMoved || payload.fields.includes('confidential')) {
      await this.registryRunner?.enqueueOrRun(event);
    }
  }
}

/** Пересчёт по удалению атрибута и смене значения компании (Р13). */
@Injectable()
export class TaskFormulaDefinitionHandler {
  static readonly eventType = CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: TaskFormulaService,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: TaskFormulaRecalcQueue,
  ) {
    this.logger.setContext(TaskFormulaDefinitionHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = customFieldDefinitionChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const defaultFormulaChanged = payload.fields?.includes('defaultFormula') === true;
    const companyChanged = payload.fields?.includes('companyValue') === true;
    const bindingsChanged = payload.fields?.includes('bindings') === true;
    const deleted = payload.change === 'deleted';
    if (!defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;

    // Выносим массовый цикл пересчёта из EventDispatcher в BullMQ (#1431).
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Выполняет партионный пересчёт/материализацию формул задач (вызывается воркером BullMQ). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = customFieldDefinitionChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    const payload = parsed.data;
    const defaultFormulaChanged = payload.fields?.includes('defaultFormula') === true;
    const companyChanged = payload.fields?.includes('companyValue') === true;
    const bindingsChanged = payload.fields?.includes('bindings') === true;
    const deleted = payload.change === 'deleted';
    if (!defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;

    // BIZ-08: при изменении формулы привязки, переменной компании, привязок или удалении
    // атрибута пересчитываем и материализуем формулы привязки затронутых типов задач.
    const attrNumber =
      companyChanged || deleted
        ? (payload.number ?? (await this.cells.numberByDefinitionId(payload.definitionId)))
        : null;
    if (this.cells.bindingTargetsForChange) {
      const targets = await this.cells.bindingTargetsForChange({
        targetKind: 'process_type',
        ...(defaultFormulaChanged || bindingsChanged ? { definitionId: payload.definitionId } : {}),
        ...(attrNumber !== null ? { attrNumber } : {}),
      });
      if (targets.length > 0) {
        await this.materializeTasksByTypes(
          targets.map((t) => t.targetId),
          event.actorId ?? null,
        );
      }
    }
    if (defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;

    // Привязки сменились: ячейки атрибута пересчитываются все — часть
    // хостов осталась без привязки (`attribute_unavailable`), часть
    // получила её обратно. Номер атрибута здесь не нужен.
    if (bindingsChanged && !deleted && !companyChanged) {
      const own = (await this.cells.dependentCellsByField(payload.definitionId)).filter(
        (cell) => cell.hostKind === 'task',
      );
      const hosts = [...new Set(own.map((cell) => cell.hostId))].sort();
      const runBatch =
        typeof this.txRunner.runRetryable === 'function'
          ? this.txRunner.runRetryable.bind(this.txRunner)
          : this.txRunner.run.bind(this.txRunner);
      for (let index = 0; index < hosts.length; index += 25) {
        const batch = hosts.slice(index, index + 25);
        await runBatch(async (tx) => {
          for (const hostId of batch) {
            await this.formulas.recalcCells(tx, event.actorId ?? null, hostId, [], 1);
          }
        });
      }
      return;
    }
    // Удаление: строки определения уже нет — номер едет в payload (#632).
    if (attrNumber === null) return;
    const cells = await this.cells.dependentCellsByAttrNumber(attrNumber);
    if (cells.length === 0) return;
    this.logger.debug(
      { number: attrNumber, cells: cells.length },
      'Массовый пересчёт формул задач',
    );
    const hosts = [
      ...new Set(cells.filter((cell) => cell.hostKind === 'task').map((c) => c.hostId)),
    ].sort();
    // Партии по 25 хостов в отдельной retryable-транзакции (защита от 10s таймаута и 40P01).
    const runBatch =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    for (let index = 0; index < hosts.length; index += 25) {
      const batch = hosts.slice(index, index + 25);
      await runBatch(async (tx) => {
        for (const hostId of batch) {
          await this.formulas.recalcCells(tx, event.actorId ?? null, hostId, [attrNumber], 1);
        }
      });
    }
  }

  /** Партионная материализация формул привязки для живых задач указанных типов (BIZ-08). */
  private async materializeTasksByTypes(
    typeIds: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (typeIds.length === 0 || typeof this.txRunner.read !== 'function') return;
    const runBatch =
      typeof this.txRunner.runRetryable === 'function'
        ? this.txRunner.runRetryable.bind(this.txRunner)
        : this.txRunner.run.bind(this.txRunner);
    let afterId: string | undefined;
    while (true) {
      const batch = await this.txRunner.read((tx) =>
        tx.task.findMany({
          where: {
            deletedAt: null,
            typeId: { in: [...typeIds] },
            ...(afterId ? { id: { gt: afterId } } : {}),
          },
          select: { id: true, typeId: true },
          orderBy: { id: 'asc' },
          take: 25,
        }),
      );
      if (batch.length === 0) break;
      await runBatch(async (tx) => {
        for (const row of batch) {
          await this.formulas.materializeBindings(tx, actorId, row.id, { placeId: row.typeId });
        }
      });
      if (batch.length < 25) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }
}
