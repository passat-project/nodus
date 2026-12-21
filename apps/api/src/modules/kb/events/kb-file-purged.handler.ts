import { Injectable } from '@nestjs/common';
import {
  FILE_EVENTS,
  KB_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';

interface FilePurgedPayload {
  fileIds?: string[];
  actorId?: string | null;
}

/**
 * Подписчик `file.purged` модуля «База знаний» (#1709):
 * удаляет осиротевшие связи `kb_page_files` для физически удалённых файлов
 * и публикует `kb.page.updated` по затронутым опубликованным статьям для
 * актуализации поисковой проекции.
 */
@Injectable()
export class KbFilePurgedHandler implements DomainEventHandler {
  static readonly eventTypes = [FILE_EVENTS.PURGED] as const;
  readonly name = 'kb.file-purged';

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
  ) {}

  async handle(event: DomainEvent): Promise<void> {
    const payload = (event.payload ?? {}) as FilePurgedPayload;
    const fileIds = Array.isArray(payload.fileIds)
      ? payload.fileIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    if (fileIds.length === 0) return;

    await this.txRunner.run(async (tx) => {
      const links = await tx.kbPageFile.findMany({
        where: { fileId: { in: fileIds } },
        select: {
          pageId: true,
          page: { select: { spaceId: true, status: true } },
        },
      });
      if (links.length === 0) return;

      await tx.kbPageFile.deleteMany({
        where: { fileId: { in: fileIds } },
      });

      // Уведомляем поиск по каждой затронутой опубликованной статье (группировка по spaceId).
      const publishedBySpace = new Map<string, Set<string>>();
      for (const link of links) {
        if (link.page.status !== 'published') continue;
        const set = publishedBySpace.get(link.page.spaceId) ?? new Set<string>();
        set.add(link.pageId);
        publishedBySpace.set(link.page.spaceId, set);
      }

      for (const [spaceId, pageIds] of publishedBySpace) {
        const list = [...pageIds];
        await this.eventBus.emit(
          tx,
          KB_EVENTS.PAGE_UPDATED,
          { pageId: list[0], spaceId, affectedPageIds: list },
          {
            actorId: payload.actorId ?? null,
            aggregateType: 'kb_page',
            aggregateId: list[0],
          },
        );
      }
    });
  }
}
