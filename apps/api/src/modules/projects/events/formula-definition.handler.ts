import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  CUSTOM_FIELD_EVENTS,
  customFieldDefinitionChangedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';

/**
 * Пересчёт формул проектов и папок по событиям реестра (#632, Р13):
 * - смена глобального значения (`fields` содержит `companyValue`) —
 *   массовый пересчёт ячеек с зависимостью `company:<n>`;
 * - удаление атрибута — ячейки, ссылавшиеся на номер (`attr_number = N`),
 *   получают `attribute_deleted` от резолвера движка.
 * Чужие хосты (задачи, письма) — не наша зона: их пересчитывают владельцы.
 */
@Injectable()
export class ProjectFormulaDefinitionHandler {
  static readonly eventType = CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectFormulaDefinitionHandler.name);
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

    const attrNumber =
      companyChanged || deleted
        ? (payload.number ?? (await this.cells.numberByDefinitionId(payload.definitionId)))
        : null;

    // BIZ-08: пересчёт и материализация формул привязки проектов (`project_type`) и папок (`node_kind`).
    if (this.cells.bindingTargetsForChange) {
      const queryBase = {
        ...(defaultFormulaChanged || bindingsChanged ? { definitionId: payload.definitionId } : {}),
        ...(attrNumber !== null ? { attrNumber } : {}),
      };
      const [projectTargets, nodeTargets] = await Promise.all([
        this.cells.bindingTargetsForChange({ targetKind: 'project_type', ...queryBase }),
        this.cells.bindingTargetsForChange({ targetKind: 'node_kind', ...queryBase }),
      ]);
      if (projectTargets.length > 0) {
        await this.materializeProjectsByTypes(
          projectTargets.map((t) => t.targetId),
          event.actorId ?? null,
        );
      }
      if (nodeTargets.length > 0) {
        await this.materializeNodesByKinds(
          nodeTargets.map((t) => t.targetId),
          event.actorId ?? null,
        );
      }
    }
    if (defaultFormulaChanged && !companyChanged && !bindingsChanged && !deleted) return;

    // Привязки сменились: все свои ячейки атрибута пересчитываются (часть
    // хостов осталась без привязки — `attribute_unavailable`).
    if (bindingsChanged && !deleted && !companyChanged) {
      const own = (await this.cells.dependentCellsByField(payload.definitionId)).filter(
        (cell) => cell.hostKind === 'project' || cell.hostKind === 'node',
      );
      const nodeHosts = own.filter((cell) => cell.hostKind === 'node').map((cell) => cell.hostId);
      const projectOf = new Map(
        (await this.nodes.listByIds(nodeHosts)).map((node) => [node.id, node.projectId]),
      );
      for (const cell of own) {
        const projectId =
          cell.hostKind === 'project' ? cell.hostId : (projectOf.get(cell.hostId) ?? null);
        if (!projectId) continue;
        await this.txRunner.run(async (tx) => {
          if (cell.hostKind === 'project') {
            await this.formulas.recalcProjectCells(tx, event.actorId ?? null, projectId, [], 1);
          } else {
            await this.formulas.recalcNodeCells(
              tx,
              event.actorId ?? null,
              projectId,
              cell.hostId,
              [],
              1,
            );
          }
        });
      }
      return;
    }
    // Удаление: строки определения уже нет — номер едет в payload (#632).
    if (attrNumber === null) return;
    const cells = (await this.cells.dependentCellsByAttrNumber(attrNumber)).filter(
      (cell) => cell.hostKind === 'project' || cell.hostKind === 'node',
    );
    if (cells.length === 0) return;
    // Папке для записи значения нужен её проект — читаем пачкой.
    const nodeHosts = cells.filter((cell) => cell.hostKind === 'node').map((cell) => cell.hostId);
    const projectOf = new Map(
      (await this.nodes.listByIds(nodeHosts)).map((node) => [node.id, node.projectId]),
    );
    const hosts = new Map<
      string,
      { hostKind: 'project' | 'node'; projectId: string; hostId: string }
    >();
    for (const cell of cells) {
      const projectId =
        cell.hostKind === 'project' ? cell.hostId : (projectOf.get(cell.hostId) ?? null);
      if (!projectId) continue;
      hosts.set(`${cell.hostKind}:${cell.hostId}`, {
        hostKind: cell.hostKind as 'project' | 'node',
        projectId,
        hostId: cell.hostId,
      });
    }
    this.logger.debug(
      { number: attrNumber, hosts: hosts.size },
      'Массовый пересчёт формул проектов и папок',
    );
    const list = [...hosts.values()];
    // Партии по 100 хостов в отдельной транзакции: массовый пересчёт не
    // должен упираться в таймаут одной tx; повтор события идемпотентен.
    for (let index = 0; index < list.length; index += 100) {
      const batch = list.slice(index, index + 100);
      await this.txRunner.run(async (tx) => {
        for (const host of batch) {
          if (host.hostKind === 'project') {
            await this.formulas.recalcProjectCells(
              tx,
              event.actorId ?? null,
              host.projectId,
              [attrNumber],
              1,
            );
          } else {
            await this.formulas.recalcNodeCells(
              tx,
              event.actorId ?? null,
              host.projectId,
              host.hostId,
              [attrNumber],
              1,
            );
          }
        }
      });
    }
  }

  /** Партионная материализация формул привязки проектов по `typeIds` (BIZ-08). */
  private async materializeProjectsByTypes(
    typeIds: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (typeIds.length === 0 || typeof this.txRunner.read !== 'function') return;
    let afterId: string | undefined;
    while (true) {
      const batch = await this.txRunner.read((tx) =>
        tx.project.findMany({
          where: { typeId: { in: [...typeIds] }, ...(afterId ? { id: { gt: afterId } } : {}) },
          select: { id: true, typeId: true },
          orderBy: { id: 'asc' },
          take: 100,
        }),
      );
      if (batch.length === 0) break;
      await this.txRunner.run(async (tx) => {
        for (const row of batch) {
          await this.formulas.materializeBindings(
            tx,
            actorId,
            'project',
            row.id,
            row.id,
            row.typeId,
          );
        }
      });
      if (batch.length < 100) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }

  /** Партионная материализация формул привязки папок по `kindIds` (BIZ-08). */
  private async materializeNodesByKinds(
    kindIds: readonly string[],
    actorId: string | null,
  ): Promise<void> {
    if (kindIds.length === 0 || typeof this.txRunner.read !== 'function') return;
    let afterId: string | undefined;
    while (true) {
      const batch = await this.txRunner.read((tx) =>
        tx.projectNode.findMany({
          where: { kindId: { in: [...kindIds] }, ...(afterId ? { id: { gt: afterId } } : {}) },
          select: { id: true, projectId: true, kindId: true },
          orderBy: { id: 'asc' },
          take: 100,
        }),
      );
      if (batch.length === 0) break;
      await this.txRunner.run(async (tx) => {
        for (const row of batch) {
          await this.formulas.materializeBindings(
            tx,
            actorId,
            'node',
            row.projectId,
            row.id,
            row.kindId,
          );
        }
      });
      if (batch.length < 100) break;
      afterId = batch[batch.length - 1]!.id;
    }
  }
}
