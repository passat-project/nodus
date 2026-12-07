import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  WORKFLOW_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type WorkflowPublishedPayload,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import {
  WORKFLOW_PRESS_HOSTS,
  type WorkflowPressHosts,
} from '../../../core/ports/workflow-press-host.port.js';
import {
  WORKFLOW_PRESS_READER,
  type WorkflowPressReader,
} from '../ports/workflow-press-reader.port.js';
import { PressRoundsService } from './press-rounds.service.js';

/**
 * Публикация маршрута (#434, Б1; #463): записи категории, уже стоящие в
 * стадиях с коллективной кнопкой, получают раунд сбора — с уведомлением
 * участников. Старт только из мутаций: само открытие карточки ничего не
 * пишет. Категория без хоста `WorkflowPressHost` (письмо до #464) пропускается.
 * Пакет по записям стадии, как перенос `workflow_migration`: каждая запись —
 * своя короткая транзакция, чтобы публикация не держала общий лок.
 */
@Injectable()
export class WorkflowPublishedPressHandler implements DomainEventHandler<WorkflowPublishedPayload> {
  static readonly eventType = WORKFLOW_EVENTS.PUBLISHED;

  private readonly logger = new Logger(WorkflowPublishedPressHandler.name);

  constructor(
    private readonly txRunner: TransactionRunner,
    @Inject(WORKFLOW_PRESS_HOSTS) private readonly hosts: WorkflowPressHosts,
    private readonly press: PressRoundsService,
    @Inject(WORKFLOW_PRESS_READER) private readonly reader: WorkflowPressReader,
  ) {}

  async handle(event: DomainEvent<WorkflowPublishedPayload>): Promise<void> {
    const { workflowId, category } = event.payload;
    if (category !== 'task' && category !== 'letter') return;
    if (!this.hosts.has(category)) return;
    const host = this.hosts.get(category);
    const stageIds = await this.reader.pressStageIds(workflowId);
    const recordIds = await host.liveIdsInStages(workflowId, stageIds);
    if (recordIds.length === 0) return;
    this.logger.log(`Публикация ${workflowId}: старт сбора для ${recordIds.length} записей`);
    for (const recordId of recordIds) {
      await this.txRunner.run((tx) =>
        this.press.ensureForStage(tx, category, recordId, { notify: true, actorId: null }),
      );
    }
  }
}
