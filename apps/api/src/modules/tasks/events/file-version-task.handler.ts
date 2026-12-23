import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  FILE_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type FileVersionCreatedPayload,
  type TaskAttachmentUpdatedPayload,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { audienceIds } from '../access/task-access.js';
import { TaskAttachmentsRepository } from '../attachments/task-attachments.repository.js';
import { filterSecretProjectAudience } from '../tasks/task-project-move.guard.js';

/**
 * Мост `file.version_created → task.attachment_updated` (#495, Р6):
 * после сохранения новой версии Word/Excel в ONLYOFFICE клиенты открытой карточки
 * задачи получают событие и без F5 обновляют `TaskDetail`, `office-session` и «Историю версий».
 */
@Injectable()
export class FileVersionTaskHandler implements DomainEventHandler<FileVersionCreatedPayload> {
  static readonly eventType = FILE_EVENTS.VERSION_CREATED;

  constructor(
    private readonly attachments: TaskAttachmentsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  async handle(event: DomainEvent<FileVersionCreatedPayload>): Promise<void> {
    const { fileId, version, size } = event.payload;
    if (!fileId || typeof version !== 'number') return;

    const links = await this.attachments.findLiveByFileIds([fileId]);
    if (links.length === 0) return;

    await this.txRunner.run(async (tx) => {
      for (const link of links) {
        const rawAudience = audienceIds(link.task);
        const activeDirectIds = link.task.systemState !== 'closed' ? rawAudience : [];
        const audience = this.projects
          ? await filterSecretProjectAudience(
              this.projects,
              link.task.projectId,
              rawAudience,
              tx,
              activeDirectIds,
            )
          : rawAudience;
        const payload: TaskAttachmentUpdatedPayload = {
          taskId: link.task.id,
          number: link.task.number,
          audience,
          fileId,
          version,
          size: typeof size === 'number' ? size : 0,
        };
        await this.eventBus.emit(tx, TASK_EVENTS.ATTACHMENT_UPDATED, payload, {
          actorId: event.actorId ?? null,
          aggregateType: 'task',
          aggregateId: link.task.id,
        });
      }
    });
  }
}
