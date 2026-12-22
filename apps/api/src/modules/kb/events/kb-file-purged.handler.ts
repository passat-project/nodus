import { Injectable, Optional } from '@nestjs/common';
import {
  FILE_EVENTS,
  KB_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  KbAccessRepository,
  kbSpaceAccessSelect,
  type KbSpaceAccessRecord,
} from '../kb-access.repository.js';
import { KbAudienceService } from '../kb-audience.service.js';

interface FilePurgedPayload {
  fileIds?: string[];
  actorId?: string | null;
}

/**
 * Подписчик `file.purged` модуля «База знаний» (#1709):
 * удаляет осиротевшие связи `kb_page_files` для физически удалённых файлов
 * и публикует `kb.page.updated` по затронутым опубликованным статьям для
 * актуализации поисковой проекции и realtime-клиентов (с учётом предков и без
 * добавления непроверенного `actorId` чужого модуля в `audience`).
 */
@Injectable()
export class KbFilePurgedHandler implements DomainEventHandler {
  static readonly eventTypes = [FILE_EVENTS.PURGED] as const;
  readonly name = 'kb.file-purged';

  constructor(
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() private readonly audience?: KbAudienceService,
    @Optional() private readonly accessRepo?: KbAccessRepository,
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
          page: {
            select: {
              spaceId: true,
              status: true,
              authorId: true,
              space: { select: kbSpaceAccessSelect },
            },
          },
        },
      });
      if (links.length === 0) return;

      await tx.kbPageFile.deleteMany({
        where: { fileId: { in: fileIds } },
      });

      const publishedPages = new Map<
        string,
        { spaceId: string; authorId?: string; space?: KbSpaceAccessRecord }
      >();
      for (const link of links) {
        if (link.page.status !== 'published') continue;
        if (!publishedPages.has(link.pageId)) {
          publishedPages.set(link.pageId, {
            spaceId: link.page.spaceId,
            authorId: link.page.authorId,
            space: link.page.space,
          });
        }
      }
      if (publishedPages.size === 0) return;

      const publishedIds = [...publishedPages.keys()];
      const ancestorsByPage = this.accessRepo
        ? await this.accessRepo.findPageAncestorsByIds(publishedIds, tx)
        : new Map<string, { id: string; status: string; authorId: string }[]>();

      // Страницы с полностью опубликованными предками группируем по `spaceId`,
      // а страницы под черновым/архивным предком эмитим отдельно (без смешения с broadcast).
      const publicBySpace = new Map<
        string,
        { space?: KbSpaceAccessRecord; authorId?: string; pageIds: string[] }
      >();
      const hiddenAncestorPages: {
        pageId: string;
        spaceId: string;
        authorId?: string;
        space?: KbSpaceAccessRecord;
        ancestors: { status: string; authorId: string }[];
      }[] = [];

      for (const [pageId, meta] of publishedPages) {
        const ancestors = ancestorsByPage.get(pageId) ?? [];
        const hasHiddenAncestor = ancestors.some((a) => a.status !== 'published');
        if (hasHiddenAncestor) {
          hiddenAncestorPages.push({ pageId, ...meta, ancestors });
          continue;
        }
        const entry = publicBySpace.get(meta.spaceId) ?? {
          space: meta.space,
          authorId: meta.authorId,
          pageIds: [],
        };
        entry.pageIds.push(pageId);
        publicBySpace.set(meta.spaceId, entry);
      }

      for (const [spaceId, entry] of publicBySpace) {
        // Актёра из `file.purged` НЕ передаём в `forPage`, чтобы не обходить права доступа к БЗ.
        const routing =
          entry.space && this.audience
            ? await this.audience.forPage(
                entry.space,
                { status: 'published', authorId: entry.authorId ?? '' },
                null,
                tx,
                { ancestors: [] },
              )
            : {};
        await this.eventBus.emit(
          tx,
          KB_EVENTS.PAGE_UPDATED,
          { pageId: entry.pageIds[0], spaceId, affectedPageIds: entry.pageIds, ...routing },
          {
            actorId: payload.actorId ?? null,
            aggregateType: 'kb_page',
            aggregateId: entry.pageIds[0],
          },
        );
      }

      for (const item of hiddenAncestorPages) {
        const routing =
          item.space && this.audience
            ? await this.audience.forPage(
                item.space,
                { status: 'published', authorId: item.authorId ?? '' },
                null,
                tx,
                { ancestors: item.ancestors },
              )
            : {};
        await this.eventBus.emit(
          tx,
          KB_EVENTS.PAGE_UPDATED,
          {
            pageId: item.pageId,
            spaceId: item.spaceId,
            affectedPageIds: [item.pageId],
            ...routing,
          },
          {
            actorId: payload.actorId ?? null,
            aggregateType: 'kb_page',
            aggregateId: item.pageId,
          },
        );
      }
    });
  }
}
