import { Inject, Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import type { WorkflowPressRoundsReader } from '../../workflows/ports/workflow-press-rounds.port.js';

/** Открытые раунды сбора для публикации маршрута (#434, #463): таблицы
 *  отметок — у движка «Процессов», а задачи, держащие кнопку, читает хост
 *  категории `task` (SQL с join'ом таблицы задач — задачная деталь). Наружу
 *  только интерфейс порта (I3). */
@Injectable()
export class WorkflowPressRoundsProvider implements WorkflowPressRoundsReader {
  constructor(@Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts) {}

  async openTransitionIds(workflowId: string, tx?: TransactionClient): Promise<Set<string>> {
    return new Set(await this.hosts.get('task').openTransitionIdsForWorkflow(workflowId, tx));
  }

  openTasks(workflowId: string, tx?: TransactionClient) {
    return this.hosts.get('task').openRecordsForWorkflow(workflowId, tx);
  }
}
