import { Inject, Injectable, Optional } from '@nestjs/common';
import { isFinalState, PROJECT_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectHoldersRepository } from './project-holders.repository.js';

/**
 * Пересчёт держателей ручной кнопки маршрута проекта (#1416):
 * вызывает `WORKFLOW_ENGINE.awaiting(tx, projectId, 'project')` (авто-вехи схемы
 * исключены адаптером), обновляет `project_action_holders` идемпотентно и при
 * реальном изменении состава эмитит `project.holders_changed` для живых счётчиков.
 */
@Injectable()
export class ProjectHoldersService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly holders: ProjectHoldersRepository,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Optional() private readonly eventBus?: EventBus,
  ) {}

  /** Пересчитывает держателей проекта в транзакции и возвращает актуальный список. */
  async recompute(
    tx: TransactionClient,
    projectId: string,
  ): Promise<{ awaiting: string[]; added: string[]; removed: string[] }> {
    const project = await this.projects.findById(projectId, tx);
    if (!project) return { awaiting: [], added: [], removed: [] };
    const awaiting =
      project.archivedAt !== null || isFinalState(project.systemState)
        ? []
        : await this.engine.awaiting(tx, projectId, 'project');
    const diff = await this.holders.replaceHolders(tx, projectId, awaiting);
    if (this.eventBus && (diff.added.length > 0 || diff.removed.length > 0)) {
      const audience = [...new Set([...diff.added, ...diff.removed])];
      await this.eventBus.emit(
        tx,
        PROJECT_EVENTS.HOLDERS_CHANGED,
        { projectId, audience },
        { aggregateType: 'project', aggregateId: projectId },
      );
    }
    return { awaiting, ...diff };
  }
}
