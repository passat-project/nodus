import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  REGISTRY_EVENTS,
  registryRowCreatedEventPayloadSchema,
  registryRowDeletedEventPayloadSchema,
  registryRowUpdatedEventPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FORMULA_CELLS, type FormulaCells } from '../../custom-fields/ports/formula-cells.port.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';

/** Партия массового пересчёта проектов/папок по событию реестра (#636). */
const HOST_BATCH = 100;

/**
 * Общий исполнитель пересчёта формул проектов и папок при изменении строк реестров (#636):
 * находит зависимые ячейки по `registry:<registryId>` (ВПР), `v:registry_row:<rowId>:`
 * и `system:registry_row:<rowId>` (ссылки) и пересчитывает их партиями (I3).
 */
@Injectable()
export class ProjectFormulaRegistryRunner {
  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectFormulaRegistryRunner.name);
  }

  async run(
    registryId: string,
    rowId: string,
    includeRowRefs: boolean,
    actorId: string | null,
  ): Promise<void> {
    const refs = [
      ...(await this.cells.dependentCellsByDepKey(`registry:${registryId}`)),
      ...(includeRowRefs
        ? [
            ...(await this.cells.dependentCellsByDepPrefix(`v:registry_row:${rowId}:`)),
            ...(await this.cells.dependentCellsByDepKey(`system:registry_row:${rowId}`)),
          ]
        : []),
    ];
    const projects = [
      ...new Set(refs.filter((c) => c.hostKind === 'project').map((c) => c.hostId)),
    ];
    const nodeIds = [...new Set(refs.filter((c) => c.hostKind === 'node').map((c) => c.hostId))];
    if (projects.length === 0 && nodeIds.length === 0) return;
    this.logger.debug(
      { registryId, rowId, projects: projects.length, nodes: nodeIds.length },
      'Пересчёт формул проектов/папок после изменения строки реестра',
    );

    for (let i = 0; i < projects.length; i += HOST_BATCH) {
      const batch = projects.slice(i, i + HOST_BATCH);
      await this.txRunner.run(async (tx) => {
        for (const projectId of batch) {
          await this.formulas.recalcProjectCells(tx, actorId, projectId, [], 1);
        }
      });
    }

    for (let i = 0; i < nodeIds.length; i += HOST_BATCH) {
      const batch = nodeIds.slice(i, i + HOST_BATCH);
      await this.txRunner.run(async (tx) => {
        const rows = await this.nodes.listByIds(batch, tx);
        const byProject = new Map<string, string[]>();
        for (const row of rows) {
          const list = byProject.get(row.projectId) ?? [];
          list.push(row.id);
          byProject.set(row.projectId, list);
        }
        for (const [projectId, ids] of byProject) {
          await this.formulas.recalcNodes(tx, actorId, projectId, ids, 1);
        }
      });
    }
  }
}

/** Новая строка реестра: пересчитывает проекты и папки с ВПР по этому реестру. */
@Injectable()
export class ProjectFormulaRegistryCreatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_CREATED;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, false, event.actorId ?? null),
    );
  }
}

/** Изменение строки реестра: пересчитывает проекты и папки с ВПР и ссылками на эту строку. */
@Injectable()
export class ProjectFormulaRegistryUpdatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_UPDATED;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}

/** Удаление строки реестра: пересчитывает проекты и папки с ВПР и ссылками на удалённую строку. */
@Injectable()
export class ProjectFormulaRegistryDeletedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_DELETED;
  constructor(private readonly runner: ProjectFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}
