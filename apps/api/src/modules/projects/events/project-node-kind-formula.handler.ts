import { Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  projectNodeKindChangedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { ProjectNodesRepository } from '../project-nodes.repository.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectFormulaRecalcQueue } from './project-formula-recalc.queue.js';
import { PROJECT_FORMULA_HOST_BATCH } from './project-formula-registry.helpers.js';

/**
 * Смена вида папки (`project.node_kind_changed`, каталожное): форма вида
 * задаёт привязки атрибутов — у папок этого вида меняется доступность
 * источников (`attribute_unavailable`). Пересчёт выносится в BullMQ партиями
 * по проектам в порядке `projectId ASC` (≤20 папок в транзакции, Р4).
 */
@Injectable()
export class ProjectNodeKindFormulaHandler {
  static readonly eventType = PROJECT_EVENTS.NODE_KIND_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly nodes: ProjectNodesRepository,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: ProjectFormulaRecalcQueue,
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
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта папок вида (из BullMQ-воркера или inline в тестах). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectNodeKindChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.change === 'created') return;
    if (
      parsed.data.change === 'updated' &&
      !parsed.data.fields.includes('form') &&
      !parsed.data.fields.includes('name')
    ) {
      return;
    }
    const KIND_PAGE_SIZE = 200;
    let totalNodes = 0;
    let afterId: string | null = null;
    const useKeyset = typeof this.nodes.listByKindPage === 'function';
    for (;;) {
      const page: { id: string; projectId: string }[] = useKeyset
        ? await this.nodes.listByKindPage(parsed.data.kindId, afterId, KIND_PAGE_SIZE)
        : await this.nodes.listByKind(parsed.data.kindId);
      if (page.length === 0) break;
      const byProject = new Map<string, string[]>();
      for (const row of page) {
        const list = byProject.get(row.projectId) ?? [];
        list.push(row.id);
        byProject.set(row.projectId, list);
      }
      const orderedProjects = [...byProject.entries()].sort(([a], [b]) => a.localeCompare(b));
      for (const [projectId, nodeIds] of orderedProjects) {
        const sortedIds = [...new Set(nodeIds)].sort();
        for (let index = 0; index < sortedIds.length; index += PROJECT_FORMULA_HOST_BATCH) {
          const batch = sortedIds.slice(index, index + PROJECT_FORMULA_HOST_BATCH);
          await this.txRunner.run((tx) =>
            this.formulas.recalcNodes(tx, event.actorId ?? null, projectId, batch, 1),
          );
        }
      }
      totalNodes += page.length;
      if (!useKeyset || page.length < KIND_PAGE_SIZE) break;
      afterId = page[page.length - 1]!.id;
    }
    if (totalNodes === 0) return;
    this.logger.debug(
      { kindId: parsed.data.kindId, nodes: totalNodes },
      'Формулы папок сменённого вида пересчитаны',
    );
  }
}
