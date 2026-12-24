import { Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  PROJECT_EVENTS,
  projectTypeChangedPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { ProjectFormulaRecalcService } from '../project-formula-recalc.service.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectFormulaRecalcQueue } from './project-formula-recalc.queue.js';
import { PROJECT_FORMULA_HOST_BATCH } from './project-formula-registry.helpers.js';

/**
 * Смена формы типа проекта (`project.type_changed`, каталожное): слот формы
 * и есть привязка атрибута (Р3/Р10 #631) — у проектов этого типа меняется
 * доступность источников (`attribute_unavailable`) и набор слотов. Пересчёт
 * выносится в BullMQ партиями по 20 проектов в порядке `id ASC`.
 */
@Injectable()
export class ProjectTypeFormulaHandler {
  static readonly eventType = PROJECT_EVENTS.TYPE_CHANGED;

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly formulas: ProjectFormulaRecalcService,
    private readonly projects: ProjectsRepository,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: ProjectFormulaRecalcQueue,
  ) {
    this.logger.setContext(ProjectTypeFormulaHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectTypeChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.change === 'created') return;
    if (!parsed.data.fields.includes('form')) return;
    if (this.queue?.isReady()) {
      await this.queue.enqueue(event);
      return;
    }
    await this.processEvent(event);
  }

  /** Исполнение пересчёта проектов типа (из BullMQ-воркера или inline в тестах). */
  async processEvent(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = projectTypeChangedPayloadSchema.safeParse(event.payload);
    if (!parsed.success || parsed.data.change === 'created') return;
    if (!parsed.data.fields.includes('form')) return;
    const projectIds = [...(await this.projects.idsByType(parsed.data.typeId))].sort();
    for (let index = 0; index < projectIds.length; index += PROJECT_FORMULA_HOST_BATCH) {
      const batch = projectIds.slice(index, index + PROJECT_FORMULA_HOST_BATCH);
      await this.txRunner.run(async (tx) => {
        for (const projectId of batch) {
          await this.formulas.recalcProjectCells(tx, event.actorId ?? null, projectId, [], 1);
        }
      });
    }
    this.logger.debug(
      { typeId: parsed.data.typeId, projects: projectIds.length },
      'Формулы проектов сменённого типа пересчитаны',
    );
  }
}
