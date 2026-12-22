import { Injectable } from '@nestjs/common';
import {
  FILE_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
  type FilePurgedPayload,
} from '@nodus/contracts';

import { HomeMediaMaintenanceRepository } from '../home-media-maintenance.repository.js';

/**
 * Подписчик `file.purged`: синхронно убирает осиротевшие привязки `report_files`
 * при физическом удалении файлов из хранилища, чтобы они не занимали лимит
 * изображений на Главной и в отчётах.
 */
@Injectable()
export class ReportFilesPurgedHandler implements DomainEventHandler<FilePurgedPayload> {
  static readonly eventType = FILE_EVENTS.PURGED;

  constructor(private readonly maintenance: HomeMediaMaintenanceRepository) {}

  async handle(event: DomainEvent<FilePurgedPayload>): Promise<void> {
    const fileIds = event.payload?.fileIds;
    if (!Array.isArray(fileIds) || fileIds.length === 0) return;
    await this.maintenance.deleteByFileIds(fileIds);
  }
}
