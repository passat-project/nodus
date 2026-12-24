import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { isTransientPgError, withSavepoint } from '../../core/database/savepoint.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  FORMULA_CELLS,
  type FormulaCellRef,
  type FormulaCells,
  type FormulaRecalcOutcome,
} from '../custom-fields/ports/formula-cells.port.js';
import { ProjectFormulaEvents } from './project-formula-events.js';
import {
  collectSubtreeNodeIds,
  dedupeFormulaCells,
  flushRecalcHostBuckets,
  loadNodeProjectMapForCells,
} from './project-formula-recalc.helpers.js';
import { materializeProjectHostBindings } from './project-binding-materialize.js';
import { ProjectNodesRepository } from './project-nodes.repository.js';
import { ProjectValuesWriter } from './project-values.writer.js';

/**
 * Пересчёт формул проекта и папок по зависимостям (#632, Р4/Р8): обработчики
 * событий находят затронутые хосты, `FORMULA_CELLS.recalc` пересчитывает
 * ячейку, значение материализует писатель модуля, событие хоста уезжает
 * штатным путём. Сбой одной ячейки изолирован (Р4) — партия не падает.
 */
@Injectable()
export class ProjectFormulaRecalcService {
  /** Потолок синхронного пересчёта в tx PATCH (#632): массовый каскад
   *  остаётся диспетчеру — tx пользователя не удлиняется. */
  private static readonly SYNC_RECALC_LIMIT = 20;
  constructor(
    private readonly nodes: ProjectNodesRepository,
    private readonly writer: ProjectValuesWriter,
    private readonly events: ProjectFormulaEvents,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectFormulaRecalcService.name);
  }

  /** Блокирует набор проектов в каноническом порядке `id ASC` до пересчёта проектов и папок. */
  async lockProjects(tx: TransactionClient, projectIds: readonly string[]): Promise<void> {
    for (const pid of [...new Set(projectIds)].sort()) {
      await this.writer.lockProject(tx, pid);
    }
  }

  /** Ячейки проекта: зависимые от номеров значений + свои (при `onlyDependentOwn` — только зависимые). */
  async recalcProjectCells(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    numbers: readonly number[],
    depth: number,
    opts?: { onlyDependentOwn?: boolean },
  ): Promise<void> {
    const dependent =
      numbers.length > 0
        ? await this.cells.dependentCellsByValues('project', projectId, numbers, tx)
        : [];
    const own =
      opts?.onlyDependentOwn && numbers.length > 0
        ? []
        : await this.cells.cellsForHost('project', projectId, tx);
    const allCells = dedupeFormulaCells([...dependent, ...own]);
    const nodeProjectMap = await loadNodeProjectMapForCells(this.nodes, allCells, tx);
    // Канонический порядок блокировок `projects (id ASC) → nodes`:
    // блокируем все затронутые проекты (вкл. проекты зависимых папок) ДО любых записей (40P01).
    const projectIdsToLock = [
      ...new Set([
        projectId,
        ...allCells.filter((cell) => cell.hostKind === 'project').map((cell) => cell.hostId),
        ...nodeProjectMap.values(),
      ]),
    ].sort();
    let sourceLocked = false;
    for (const pid of projectIdsToLock) {
      const ok = await this.writer.lockProject(tx, pid);
      if (pid === projectId) sourceLocked = Boolean(ok);
    }
    if (!sourceLocked) return;
    await this.recalcHostCells(tx, actorId, projectId, allCells, depth, nodeProjectMap);
    // BIZ-08: материализуем формулы привязки типа проекта в JSONB с пробросом глубины каскада.
    await this.materializeBindings(tx, actorId, 'project', projectId, projectId, undefined, depth);
  }

  /** Ячейки папки: зависимые от номеров значений + свои (при `onlyDependentOwn` — только зависимые). */
  async recalcNodeCells(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    nodeId: string,
    numbers: readonly number[],
    depth: number,
    opts?: { onlyDependentOwn?: boolean },
  ): Promise<void> {
    const dependent =
      numbers.length > 0
        ? await this.cells.dependentCellsByValues('node', nodeId, numbers, tx)
        : [];
    const own =
      opts?.onlyDependentOwn && numbers.length > 0
        ? []
        : await this.cells.cellsForHost('node', nodeId, tx);
    const allCells = dedupeFormulaCells([...dependent, ...own]);
    const nodeProjectMap = await loadNodeProjectMapForCells(this.nodes, allCells, tx);
    // Канонический порядок блокировок `projects (id ASC) → structure → node`:
    // блокируем ВСЕ затронутые проекты (свой, зависимые и проекты зависимых папок) строго ДО lockNode.
    const projectIdsToLock = [
      ...new Set([
        projectId,
        ...allCells.filter((cell) => cell.hostKind === 'project').map((cell) => cell.hostId),
        ...nodeProjectMap.values(),
      ]),
    ].sort();
    for (const pid of projectIdsToLock) {
      await this.writer.lockProject(tx, pid);
    }
    await this.writer.lockNode(tx, projectId, nodeId);
    await this.recalcHostCells(tx, actorId, projectId, allCells, depth, nodeProjectMap);
    // BIZ-08: материализуем формулы привязки вида папки в JSONB с пробросом глубины каскада.
    await this.materializeBindings(tx, actorId, 'node', projectId, nodeId, undefined, depth);
  }

  /** Материализация формул привязки проекта или папки (BIZ-08). */
  materializeBindings(
    tx: TransactionClient,
    actorId: string | null,
    hostKind: 'project' | 'node',
    projectId: string,
    hostId: string,
    placeId?: string | null,
    depth?: number,
  ): Promise<void> {
    return materializeProjectHostBindings({
      tx,
      cells: this.cells,
      writer: this.writer,
      hostKind,
      projectId,
      hostId,
      actorId,
      placeId,
      depth,
      log: this.logger,
    });
  }

  /**
   * Синхронный пересчёт ячеек папки в транзакции PATCH (#632): ответ
   * мутации и следующий GET обязаны нести свежие значения — асинхронный
   * обработчик опаздывает на цикл диспетчера (карточка «отстаёт на шаг»).
   * Свыше лимита ячеек — пропуск: каскад догонит диспетчер.
   */
  async recalcNodeAfterValuesChange(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    nodeId: string,
    fieldIds: readonly string[],
  ): Promise<void> {
    const numbers = await this.numbersOf(tx, fieldIds);
    if (numbers.length > 0 && (await this.withinSyncLimit(tx, 'node', nodeId, numbers))) {
      await this.recalcNodeCells(tx, actorId, projectId, nodeId, numbers, 1);
      return;
    }
    // BIZ-08: даже без собственных ячеек формулы привязки вида материализуются сразу.
    await this.materializeBindings(tx, actorId, 'node', projectId, nodeId, undefined, 1);
  }

  /**
   * Синхронный пересчёт ячеек проекта в транзакции PATCH (#632) —
   * симметрично папке: свежий ответ мутации без ожидания диспетчера.
   */
  async recalcProjectAfterValuesChange(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    fieldIds: readonly string[],
  ): Promise<void> {
    const numbers = await this.numbersOf(tx, fieldIds);
    if (numbers.length > 0 && (await this.withinSyncLimit(tx, 'project', projectId, numbers))) {
      await this.recalcProjectCells(tx, actorId, projectId, numbers, 1);
      return;
    }
    // BIZ-08: даже без собственных ячеек формулы привязки типа материализуются сразу.
    await this.materializeBindings(tx, actorId, 'project', projectId, projectId, undefined, 1);
  }

  /** Номера определений изменённых атрибутов (адрес зависимостей). */
  private async numbersOf(tx: TransactionClient, fieldIds: readonly string[]): Promise<number[]> {
    const numbers: number[] = [];
    for (const fieldId of fieldIds) {
      const number = await this.cells.numberByDefinitionId(fieldId, tx);
      if (number !== null) numbers.push(number);
    }
    return numbers;
  }

  /** Мал ли каскад для синхронного пересчёта в tx пользователя. */
  private async withinSyncLimit(
    tx: TransactionClient,
    hostKind: 'project' | 'node',
    hostId: string,
    numbers: readonly number[],
  ): Promise<boolean> {
    const dependent = await this.cells.dependentCellsByValues(hostKind, hostId, numbers, tx);
    const own = await this.cells.cellsForHost(hostKind, hostId, tx);
    const total = dedupeFormulaCells([...dependent, ...own]).length;
    return total > 0 && total <= ProjectFormulaRecalcService.SYNC_RECALC_LIMIT;
  }

  /**
   * Пересчёт поддерева (перенос/удаление папки, #632): цепочка предков
   * меняется у узла и всех его потомков. Зависимости `tree:project:<id>`
   * порт по ключу не отдаёт — пересчитываем ячейки затронутых хостов
   * (Р4: «поддерево + старый/новый родитель»).
   */
  async recalcStructure(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    rootIds: readonly string[],
    depth: number,
  ): Promise<void> {
    if (rootIds.length === 0) return;
    const tree = await this.nodes.listByProject(projectId, tx);
    const affected = collectSubtreeNodeIds(tree, rootIds);
    await this.recalcNodes(tx, actorId, projectId, affected, depth);
  }

  /** Пересчёт ячеек и материализации формул привязок набора папок (смена вида, задачи, структура). */
  async recalcNodes(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    nodeIds: readonly string[],
    depth: number,
  ): Promise<void> {
    for (const nodeId of [...nodeIds].sort()) {
      await this.writer.lockNode(tx, projectId, nodeId);
      const cells = await this.cells.cellsForHost('node', nodeId, tx);
      await this.recalcHostCells(tx, actorId, projectId, cells, depth);
      // BIZ-08: материализуем формулы привязки вида папки в JSONB (как в recalcNodeCells).
      await this.materializeBindings(tx, actorId, 'node', projectId, nodeId, undefined, depth);
    }
  }

  /**
   * Батчевый пересчёт ячеек с группировкой по хосту (W10-10): 1 UPDATE + 1 событие
   * на хост вместо K, очистка JSONB и `FORMULA_CHANGED` при `cycle`, поштучный fallback
   * под SAVEPOINT при сбое отдельной ячейки и проброс транзиентных ошибок PG.
   */
  private async recalcHostCells(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    cells: readonly FormulaCellRef[],
    depth: number,
    prefetchedNodeProjects?: ReadonlyMap<string, string>,
  ): Promise<void> {
    const nodeProjectMap =
      prefetchedNodeProjects ?? (await loadNodeProjectMapForCells(this.nodes, cells, tx));
    const outcomes: { cell: FormulaCellRef; outcome: FormulaRecalcOutcome }[] = [];
    for (const cell of cells) {
      if (cell.hostKind !== 'project' && cell.hostKind !== 'node') continue;
      const outcome = await this.recalcOrNull(tx, cell, depth);
      if (outcome) outcomes.push({ cell, outcome });
    }
    await flushRecalcHostBuckets({
      writer: this.writer,
      events: this.events,
      logger: this.logger,
      tx,
      actorId,
      projectId,
      depth,
      nodeProjectMap,
      outcomes,
    });
  }

  /**
   * Пересчёт ячейки с изоляцией сбоя внутри SAVEPOINT (W10-01): падение SQL
   * не отравляет транзакцию (`25P02`), а `40P01`/`55P03` пробрасываются наверх.
   */
  private async recalcOrNull(
    tx: TransactionClient,
    cell: FormulaCellRef,
    depth: number,
  ): Promise<FormulaRecalcOutcome | null> {
    try {
      return await withSavepoint(tx, `pfr_${cell.fieldId.slice(0, 8)}`, () =>
        this.cells.recalc(tx, cell, depth),
      );
    } catch (error) {
      if (isTransientPgError(error)) throw error;
      this.logger.warn(
        { cell, error: error instanceof Error ? error.message : String(error) },
        'Ячейка формулы не пересчитана',
      );
      return null;
    }
  }
}
