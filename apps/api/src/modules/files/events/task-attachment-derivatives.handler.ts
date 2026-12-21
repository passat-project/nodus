import { Injectable, Optional } from '@nestjs/common';
import {
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type TaskAttachmentAddedPayload,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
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
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<TaskAttachmentAddedPayload>): Promise<void> {
    if (this.flags && !(await this.flags.isEnabled('tasks'))) return;
    const fileId = event.payload?.fileId;
    if (!fileId) return;
    const file = await this.files.findById(fileId);
    if (!file || file.scanStatus === 'infected' || !this.derivatives.shouldGeneratePdf(file.name))
      return;
    await this.queue.enqueuePdf(fileId, file.version);
  }
}
