import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  projectNodeKindChangedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';

/**
 * Смена вида папки (`project.node_kind_changed`, каталожное): форма вида
 * задаёт привязки атрибутов — у папок этого вида меняется доступность
 * источников (`attribute_unavailable`). Пересчёт партиями по проектам
 * (≤100 папок в транзакции, Р4).
 */
@Injectable()
export class ProjectNodeKindFormulaHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_KIND_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ProjectNodeKindFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeKindChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.change === 'created') return;
    if (
      parsed.data.change === 'updated' &&
      !parsed.data.fields.includes('form') &&
      !parsed.data.fields.includes('name')
    ) {
      return;
    }
    const rows = await this.nodes.listByKind(parsed.data.kindId);
    if (rows.length === 0) return;
    const byProject = new Map<string, string[]>();
    for (const row of rows) {
      const list = byProject.get(row.projectId) ?? [];
      list.push(row.id);
      byProject.set(row.projectId, list);
    }
    for (const [projectId, nodeIds] of byProject) {
      for (let index = 0; index < nodeIds.length; index += 100) {
        const batch = nodeIds.slice(index, index + 100);
        await this.txRunner.run((tx) =>
          this.formulas.recalcNodes(tx, event.actorId ?? null, projectId, batch, 1),
        );
      }
    }
    this.logger.debug(
      { kindId: parsed.data.kindId, nodes: rows.length },
      'Формулы папок сменённого вида пересчитаны',
    );
  }
}
