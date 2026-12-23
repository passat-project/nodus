import { Inject, Injectable } from '@nestjs/common';
import type { CustomFieldValue } from '@nodus/contracts';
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
import { dedupeFormulaCells, writeProjectHostBucket } from './project-formula-recalc.helpers.js';
import { materializeProjectHostBindings } from './project-binding-materialize.js';
import { ProjectNodesRepository } from './project-nodes.repository.js';
import { ProjectValuesWriter } from './project-values.writer.js';
import { childrenByParent } from './project-structure.tree.js';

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

  /** Ячейки проекта: зависимые от номеров значений + все свои (Р4). */
  async recalcProjectCells(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    numbers: readonly number[],
    depth: number,
  ): Promise<void> {
    const dependent =
      numbers.length > 0
        ? await this.cells.dependentCellsByValues('project', projectId, numbers, tx)
        : [];
    const own = await this.cells.cellsForHost('project', projectId, tx);
    const allCells = dedupeFormulaCells([...dependent, ...own]);
    const nodeProjectMap = await this.loadNodeProjectMap(allCells, tx);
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
    // BIZ-08: материализуем формулы привязки типа проекта в JSONB.
    await this.materializeBindings(tx, actorId, 'project', projectId, projectId);
  }

  /** Ячейки папки: зависимые от номеров значений + все свои (Р4). */
  async recalcNodeCells(
    tx: TransactionClient,
    actorId: string | null,
    projectId: string,
    nodeId: string,
    numbers: readonly number[],
    depth: number,
  ): Promise<void> {
    const dependent =
      numbers.length > 0
        ? await this.cells.dependentCellsByValues('node', nodeId, numbers, tx)
        : [];
    const own = await this.cells.cellsForHost('node', nodeId, tx);
    const allCells = dedupeFormulaCells([...dependent, ...own]);
    const nodeProjectMap = await this.loadNodeProjectMap(allCells, tx);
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
    // BIZ-08: материализуем формулы привязки вида папки в JSONB.
    await this.materializeBindings(tx, actorId, 'node', projectId, nodeId);
  }

  /** Загружает карту `nodeId → projectId` для всех папок-хостов набора ячеек. */
  private async loadNodeProjectMap(
    cells: readonly FormulaCellRef[],
    tx: TransactionClient,
  ): Promise<Map<string, string>> {
    const nodeHostIds = [
      ...new Set(cells.filter((cell) => cell.hostKind === 'node').map((cell) => cell.hostId)),
    ];
    const nodeProjectMap = new Map<string, string>();
    if (nodeHostIds.length > 0 && typeof this.nodes.listByIds === 'function') {
      const nodeRows = await this.nodes.listByIds(nodeHostIds, tx);
      for (const row of nodeRows) nodeProjectMap.set(row.id, row.projectId);
    }
    return nodeProjectMap;
  }

  /** Материализация формул привязки проекта или папки (BIZ-08). */
  materializeBindings(
    tx: TransactionClient,
    actorId: string | null,
    hostKind: 'project' | 'node',
    projectId: string,
    hostId: string,
    placeId?: string | null,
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
    await this.materializeBindings(tx, actorId, 'node', projectId, nodeId);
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
    await this.materializeBindings(tx, actorId, 'project', projectId, projectId);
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
    const roots = [...new Set(rootIds)];
    if (roots.length === 0) return;
    const tree = await this.nodes.listByProject(projectId, tx);
    const children = childrenByParent(tree);
    const known = new Set(tree.map((node) => node.id));
    const affected = new Set<string>();
    for (const root of roots) {
      if (!known.has(root)) continue;
      const stack = [root];
      while (stack.length > 0) {
        const current = stack.pop()!;
        if (affected.has(current)) continue;
        affected.add(current);
        for (const child of children.get(current) ?? []) stack.push(child.id);
      }
    }
    await this.recalcNodes(tx, actorId, projectId, [...affected], depth);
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
      await this.materializeBindings(tx, actorId, 'node', projectId, nodeId);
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
    type PendingHost = {
      hostKind: 'project' | 'node';
      hostId: string;
      targetProjectId: string;
      patch: Record<string, CustomFieldValue | null>;
      changed: Array<{ fieldId: string; value: CustomFieldValue | null }>;
      errors: Array<{ fieldId: string; hasError: boolean }>;
    };
    const nodeProjectMap = prefetchedNodeProjects ?? (await this.loadNodeProjectMap(cells, tx));
    const byHost = new Map<string, PendingHost>();
    for (const cell of cells) {
      if (cell.hostKind !== 'project' && cell.hostKind !== 'node') continue;
      const outcome = await this.recalcOrNull(tx, cell, depth);
      if (!outcome) continue;
      if (outcome.silent && outcome.error?.code !== 'cycle') continue;
      const targetProjectId =
        cell.hostKind === 'project' ? cell.hostId : (nodeProjectMap.get(cell.hostId) ?? projectId);
      const key = `${cell.hostKind}:${cell.hostId}`;
      const bucket = byHost.get(key) ?? {
        hostKind: cell.hostKind,
        hostId: cell.hostId,
        targetProjectId,
        patch: {},
        changed: [],
        errors: [],
      };
      if (outcome.changed) {
        bucket.patch[cell.fieldId] = outcome.value;
        bucket.changed.push({ fieldId: cell.fieldId, value: outcome.value });
      }
      if (outcome.errorChanged) {
        bucket.errors.push({ fieldId: cell.fieldId, hasError: outcome.error !== null });
      }
      byHost.set(key, bucket);
    }
    // Пишем сначала проекты (в порядке id ASC), затем папки (в порядке targetProjectId, hostId ASC).
    const orderedBuckets = [...byHost.values()].sort((a, b) => {
      if (a.hostKind !== b.hostKind) return a.hostKind === 'project' ? -1 : 1;
      const cmpProj = a.targetProjectId.localeCompare(b.targetProjectId);
      return cmpProj !== 0 ? cmpProj : a.hostId.localeCompare(b.hostId);
    });
    for (const bucket of orderedBuckets) {
      const failed = await writeProjectHostBucket(this.writer, this.logger, tx, actorId, bucket);
      for (const err of bucket.errors) {
        if (failed.has(err.fieldId)) continue;
        await this.events.emitChanged(
          tx,
          actorId,
          bucket.hostKind,
          bucket.hostId,
          bucket.targetProjectId,
          err.fieldId,
          err.hasError,
        );
      }
    }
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
