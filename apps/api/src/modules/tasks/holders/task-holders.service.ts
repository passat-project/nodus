import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import { TASK_EVENTS } from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { invalidateAllTaskDecidersCaches } from '../access/task-deciders.service.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import { TaskHoldersRepository } from './task-holders.repository.js';

/** Пачка задач при первичном прогреве пустой проекции `task_action_holders`. */
const BACKFILL_BATCH = 100;

/**
 * Пересчёт держателей «Моих действий» задачи (#438, ADR-0026):
 * кто сейчас ждёт кнопку или отметку сбора — чистая функция движка
 * `WORKFLOW_ENGINE.awaiting(tx, taskId, 'task')`. Идемпотентно: при неизменном
 * составе таблица и outbox не трогаются; при изменении эмитится адресное
 * `task.holders_changed` (audience = added ∪ removed) для живого счётчика.
 */
@Injectable()
export class TaskHoldersService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TaskHoldersService.name);

  constructor(
    private readonly holders: TaskHoldersRepository,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
  ) {}

  /** Однократный прогрев пустой таблицы проекции на существующей БД после миграции #438. */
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
        this.logger.log(`Проекция task_action_holders прогрета для ${total} задач`);
      }
    } catch (error) {
      this.logger.warn(
        `Не удалось прогреть task_action_holders при старте: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Возвращает актуальных держателей действий задачи из движка маршрутов (без записи в проекцию, #1616). */
  async awaitingIds(tx: TransactionClient, taskId: string): Promise<string[]> {
    return this.engine.awaiting(tx, taskId, 'task');
  }

  /** Пересчитать держателей задачи в транзакции вызывающего. Удалённая задача
   *  очищает свой набор; при `emit !== false` и реальном диффе шлёт `task.holders_changed`. */
  async recompute(
    tx: TransactionClient,
    taskId: string,
    options: { emit?: boolean } = {},
  ): Promise<{ added: string[]; removed: string[] }> {
    const task = await this.holders.findTaskState(taskId, tx);
    if (!task) {
      const diff = await this.holders.replaceHolders(tx, taskId, []);
      return diff;
    }
    const awaiting = task.deletedAt !== null ? [] : await this.engine.awaiting(tx, taskId, 'task');
    const diff = await this.holders.replaceHolders(tx, taskId, awaiting);
    if (diff.added.length > 0 || diff.removed.length > 0) {
      // Сбрасываем кэш решающих сразу, чтобы новый решающий не получал 404/старый счётчик (#1616).
      invalidateAllTaskDecidersCaches([...diff.added, ...diff.removed]);
    }
    if (
      options.emit !== false &&
      this.eventBus &&
      (diff.added.length > 0 || diff.removed.length > 0)
    ) {
      // Включаем активных постановщика и ответственного в аудиторию `task.holders_changed`,
      // чтобы плитка канбана и карточка обновляли «Ожидает решения» без F5 (#2018, F3).
      const watchIds = [task.creatorId, task.assigneeId].filter((id): id is string => Boolean(id));
      const activeWatchIds =
        watchIds.length > 0 && typeof this.profiles?.filterActiveUserIds === 'function'
          ? await this.profiles.filterActiveUserIds(watchIds, tx)
          : watchIds;
      const audience = [...new Set([...diff.added, ...diff.removed, ...activeWatchIds])];
      await this.eventBus.emit(
        tx,
        TASK_EVENTS.HOLDERS_CHANGED,
        { taskId, audience },
        { aggregateType: 'task', aggregateId: taskId },
      );
    }
    return diff;
  }
}
