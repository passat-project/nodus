import { Injectable } from '@nestjs/common';
import {
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type TaskAttachmentAddedPayload,
} from '@nodus/contracts';

import { DerivativesQueue } from '../derivatives/derivatives.queue.js';
import { DerivativesService } from '../derivatives/derivatives.service.js';
import { FilesRepository } from '../files.repository.js';

/**
 * Подписка `files` на `task.attachment_added` (#495, Р6):
 * для офисных вложений задач ставит генерацию PDF-копии в BullMQ (фолбэк при
 * недоступности ONLYOFFICE и быстрый предпросмотр). Связь модулей строго событием (I3).
 */
@Injectable()
export class TaskAttachmentDerivativesHandler implements DomainEventHandler<TaskAttachmentAddedPayload> {
  static readonly eventType = TASK_EVENTS.ATTACHMENT_ADDED;

  constructor(
    private readonly files: FilesRepository,
    private readonly derivatives: DerivativesService,
    private readonly queue: DerivativesQueue,
  ) {}

  async handle(event: DomainEvent<TaskAttachmentAddedPayload>): Promise<void> {
    const fileId = event.payload?.fileId;
    if (!fileId) return;
    const file = await this.files.findById(fileId);
    if (!file || !this.derivatives.shouldGeneratePdf(file.name)) return;
    await this.queue.enqueuePdf(fileId, file.version);
  }
}
