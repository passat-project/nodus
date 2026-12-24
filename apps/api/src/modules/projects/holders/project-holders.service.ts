import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import { isFinalState, PROJECT_EVENTS } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import { ProjectsRepository } from '../projects.repository.js';
import { ProjectSchemeMilestoneService } from '../scheme/project-scheme-milestone.service.js';
import {
  getCachedReadyManualMilestoneIds,
  resolveReadyManualMilestoneIds,
  runWithReadyMilestonesCache,
} from '../workflow/project-workflow-adapter.helpers.js';
import { ProjectHoldersRepository } from './project-holders.repository.js';

/** Пачка проектов при первичном прогреве пустой проекции `project_action_holders`. */
const BACKFILL_BATCH = 20;

/**
 * Пересчёт держателей ручной кнопки маршрута проекта (#1416):
 * вызывает `WORKFLOW_ENGINE.awaiting(tx, projectId, 'project')` (авто-вехи схемы
 * исключены адаптером), обновляет `project_action_holders` под `FOR UPDATE` на
 * строке проекта (исключает гонки с параллельной сменой состава) и при реальном
 * изменении состава эмитит `project.holders_changed` для живых счётчиков.
 */
@Injectable()
export class ProjectHoldersService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProjectHoldersService.name);

  constructor(
    private readonly projects: ProjectsRepository,
    private readonly holders: ProjectHoldersRepository,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() private readonly milestones?: ProjectSchemeMilestoneService,
  ) {}

  /** Однократный прогрев пустой таблицы проекции на существующей БД после миграции #1416. */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.txRunner) return;
    try {
      if (await this.holders.hasAny()) return;
      let afterId: string | null = null;
      let total = 0;
      for (;;) {
        const batch = await this.holders.liveAllPage(afterId, BACKFILL_BATCH);
        if (batch.length === 0) break;
        await this.txRunner.run(async (tx) => {
          for (const row of batch) {
            await this.recompute(tx, row.id, { emit: false });
          }
        });
        total += batch.length;
        afterId = batch[batch.length - 1]!.id;
        if (batch.length < BACKFILL_BATCH) break;
      }
      if (total > 0) {
        this.logger.log(`Проекция project_action_holders прогрета для ${total} проектов`);
      }
    } catch (error) {
      this.logger.warn(
        `Не удалось прогреть project_action_holders при старте: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Пересчитывает держателей проекта в транзакции под `FOR UPDATE` и возвращает актуальный список. */
  async recompute(
    tx: TransactionClient,
    projectId: string,
    options: { emit?: boolean } = {},
  ): Promise<{ awaiting: string[]; added: string[]; removed: string[] }> {
    return runWithReadyMilestonesCache(async () => {
      const project = await this.projects.lockForUpdate(tx, projectId);
      if (!project) {
        const diff = await this.holders.replaceHolders(tx, projectId, [], '');
        return { awaiting: [], added: diff.added, removed: diff.removed };
      }
      const inactive = project.archivedAt !== null || isFinalState(project.systemState);
      const awaiting = inactive ? [] : await this.engine.awaiting(tx, projectId, 'project');
      let milestoneKey = '';
      if (!inactive && awaiting.length > 0) {
        if (this.milestones) {
          let readyIds = getCachedReadyManualMilestoneIds(projectId);
          if (!readyIds) {
            const fullProject = await this.projects.findById(projectId, tx);
            readyIds = fullProject
              ? await resolveReadyManualMilestoneIds(tx, fullProject, this.milestones)
              : new Set<string>();
          }
          milestoneKey = `${project.stageId}:${[...readyIds].sort().join(',')}`;
        } else {
          milestoneKey = project.stageId;
        }
      }
      const diff = await this.holders.replaceHolders(tx, projectId, awaiting, milestoneKey);
      const reset = diff.reset ?? [];
      if (
        options.emit !== false &&
        this.eventBus &&
        (diff.added.length > 0 || diff.removed.length > 0 || reset.length > 0)
      ) {
        const audience = [...new Set([...diff.added, ...diff.removed, ...reset])];
        await this.eventBus.emit(
          tx,
          PROJECT_EVENTS.HOLDERS_CHANGED,
          { projectId, audience },
          { aggregateType: 'project', aggregateId: projectId },
        );
      }
      return { awaiting, added: diff.added, removed: diff.removed };
    });
  }
}
