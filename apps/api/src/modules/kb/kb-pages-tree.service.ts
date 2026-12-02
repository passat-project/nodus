import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  KB_EVENTS,
  KB_LIMITS,
  type KbPageDetail,
  type KbPageRevisionDetail,
  type KbPageRevisionList,
  type KbPageStatus,
  type KbSpaceSearchResponse,
  type KbTreeResponse,
  type MoveKbPageInput,
  type SearchKbSpaceQuery,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { KbAccessRepository } from './kb-access.repository.js';
import { KbAccessService, type KbActor } from './kb-access.service.js';
import {
  buildBreadcrumbsForNode,
  buildKbSearchSnippet,
  computeKbContentSha,
  filterVisibleKbTree,
  formatPathLabel,
} from './kb-content.utils.js';
import { KbPagesMapper } from './kb-pages.mapper.js';
import { KbPagesRepository } from './kb-pages.repository.js';
import { KbPagesService } from './kb-pages.service.js';

/**
 * Сервис структурных переносов (`move`) и истории версий статей (`revisions`) (#1208).
 * Вынесен из `KbPagesService` для соблюдения I5 (≤ 300 строк) и чёткого разделения ответственности.
 */
@Injectable()
export class KbPagesTreeService {
  constructor(
    private readonly repository: KbPagesRepository,
    private readonly accessRepo: KbAccessRepository,
    private readonly pages: KbPagesService,
    private readonly access: KbAccessService,
    private readonly mapper: KbPagesMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
  ) {}

  /**
   * Перемещает узел к новому родителю и позиции под `pg_advisory_xact_lock`,
   * проверяет отсутствие циклов и потолок глубины ≤ 12, плотно перенумеровывает сиблингов.
   */
  async movePage(actor: KbActor, pageId: string, input: MoveKbPageInput): Promise<KbTreeResponse> {
    const existing = await this.repository.findById(pageId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(existing.space, actor, {
      fresh: true,
    });
    this.access.assertSpaceWritable(spaceAccess);

    if (existing.status === 'archived') {
      throw new DomainException(ErrorCode.CONFLICT, 'Archived node cannot be moved');
    }

    await this.txRunner.run(async (tx) => {
      await this.repository.lockSpaceTree(tx, existing.spaceId);
      const current = await this.repository.findById(pageId, tx);
      if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');

      const nextParentId = input.parentId;
      if (nextParentId === pageId) {
        throw new DomainException(ErrorCode.KB_PAGE_CYCLE, 'Cannot move node into itself');
      }

      const subtree = await this.repository.subtreeWithDepth(tx, pageId);
      const subtreeIds = new Set(subtree.map((item) => item.id));
      const maxOffset = subtree.reduce((max, item) => Math.max(max, item.depthOffset), 0);

      let parentDepth = 0;
      if (nextParentId) {
        const parent = await this.repository.findById(nextParentId, tx);
        if (!parent || parent.spaceId !== current.spaceId || parent.status === 'archived') {
          throw new DomainException(ErrorCode.KB_PARENT_INVALID, 'Invalid target parent');
        }
        if (subtreeIds.has(nextParentId)) {
          throw new DomainException(
            ErrorCode.KB_PAGE_CYCLE,
            'Cannot move node into its descendant',
          );
        }
        const parentChain = await this.repository.ancestorChain(nextParentId, tx);
        if (parentChain.some((ancestor) => ancestor.id === pageId)) {
          throw new DomainException(ErrorCode.KB_PAGE_CYCLE, 'Cycle detected in page tree');
        }
        parentDepth = parentChain.length;
      }

      if (parentDepth + 1 + maxOffset > KB_LIMITS.treeMaxDepth) {
        throw new DomainException(ErrorCode.KB_DEPTH_LIMIT, 'Maximum tree depth exceeded');
      }

      const oldParentId = current.parentId;
      if (oldParentId === nextParentId) {
        const siblings = (
          await this.repository.listSiblingIds(tx, current.spaceId, oldParentId)
        ).filter((id) => id !== pageId);
        const targetPos = Math.max(0, Math.min(input.position, siblings.length));
        siblings.splice(targetPos, 0, pageId);
        await this.repository.rewriteSortOrder(tx, siblings);
      } else {
        const oldSiblings = (
          await this.repository.listSiblingIds(tx, current.spaceId, oldParentId)
        ).filter((id) => id !== pageId);
        const newSiblings = (
          await this.repository.listSiblingIds(tx, current.spaceId, nextParentId)
        ).filter((id) => id !== pageId);
        const targetPos = Math.max(0, Math.min(input.position, newSiblings.length));
        newSiblings.splice(targetPos, 0, pageId);

        await this.repository.updateWithOptionalRevision(tx, pageId, {
          parentId: nextParentId,
          sortOrder: targetPos,
          updatedById: actor.id,
        });
        await this.repository.rewriteSortOrder(tx, oldSiblings);
        await this.repository.rewriteSortOrder(tx, newSiblings);
      }

      await this.eventBus.emit(
        tx,
        KB_EVENTS.PAGE_MOVED,
        {
          pageId,
          spaceId: current.spaceId,
          affectedPageIds: subtree.map((item) => item.id),
        },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: pageId },
      );
    });

    return this.pages.getTree(actor, existing.spaceId, false);
  }

  /** Возвращает историю версий статьи (читателю без прав правки скрыты чужие черновые ревизии). */
  async listRevisions(actor: KbActor, pageId: string): Promise<KbPageRevisionList> {
    const page = await this.repository.findById(pageId);
    if (!page) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(page.space, actor);
    if (!this.access.canReadPage(page, spaceAccess, actor.id)) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    }
    await this.pages.loadReadableBreadcrumbs(page.id, spaceAccess, actor.id);
    const rows = await this.repository.listRevisions(pageId);
    const visibleRows = spaceAccess.canEdit
      ? rows
      : rows.filter((row) => row.status === 'published' || row.authorId === actor.id);
    const items = await this.mapper.toRevisionSummaries(visibleRows);
    return { items };
  }

  /** Возвращает конкретную ревизию статьи (чужие черновые ревизии скрыты для читателя — 404). */
  async getRevision(
    actor: KbActor,
    pageId: string,
    version: number,
  ): Promise<KbPageRevisionDetail> {
    const page = await this.repository.findById(pageId);
    if (!page) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(page.space, actor);
    if (!this.access.canReadPage(page, spaceAccess, actor.id)) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    }
    await this.pages.loadReadableBreadcrumbs(page.id, spaceAccess, actor.id);
    const revision = await this.repository.findRevision(pageId, version);
    if (
      !revision ||
      (!spaceAccess.canEdit && revision.status !== 'published' && revision.authorId !== actor.id)
    ) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Revision not found');
    }
    return this.mapper.toRevisionDetail(revision);
  }

  /** Восстанавливает статью до указанной версии (append-only: создаётся версия `current + 1`). */
  async restoreRevision(actor: KbActor, pageId: string, version: number): Promise<KbPageDetail> {
    const existing = await this.repository.findById(pageId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(existing.space, actor, {
      fresh: true,
    });
    this.access.assertSpaceWritable(spaceAccess);

    if (existing.status === 'archived') {
      throw new DomainException(
        ErrorCode.CONFLICT,
        'Archived page must be restored before reverting',
      );
    }

    const revision = await this.repository.findRevision(pageId, version);
    if (!revision) throw new DomainException(ErrorCode.NOT_FOUND, 'Revision not found');

    const restored = await this.txRunner.run(async (tx) => {
      const locked = await this.repository.lockPage(tx, pageId);
      if (!locked) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');

      const nextVersion = locked.version + 1;
      const contentMarkdown = revision.contentMarkdown;
      const row = await this.repository.updateWithOptionalRevision(
        tx,
        pageId,
        {
          title: revision.title,
          contentMarkdown,
          contentSha: computeKbContentSha(revision.title, contentMarkdown),
          version: nextVersion,
          updatedById: actor.id,
        },
        {
          version: nextVersion,
          title: revision.title,
          contentMarkdown,
          status: existing.status,
          changeNote: `Восстановлено из версии v${version}`,
          authorId: actor.id,
        },
      );

      await this.eventBus.emit(
        tx,
        KB_EVENTS.PAGE_UPDATED,
        { pageId: row.id, spaceId: row.spaceId, affectedPageIds: [row.id] },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: row.id },
      );
      return row;
    });

    const breadcrumbs = await this.pages.loadBreadcrumbs(restored.id);
    return this.mapper.toPageDetail(restored, spaceAccess, breadcrumbs);
  }

  /** Ищет статьи внутри одной базы с проверкой видимости всей цепочки предков (без утечки черновиков). */
  async searchInSpace(
    actor: KbActor,
    spaceId: string,
    query: SearchKbSpaceQuery,
  ): Promise<KbSpaceSearchResponse> {
    const space = await this.accessRepo.findSpaceForAccess(spaceId);
    if (!space) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const spaceAccess = await this.access.resolveSpaceAccess(space, actor);
    this.access.assertSpaceReadable(spaceAccess);

    const [hits, treeRows] = await Promise.all([
      this.repository.searchInSpace(spaceId, query.q, spaceAccess.canEdit, actor.id, query.limit),
      this.repository.listTree(spaceId, spaceAccess.canEdit),
    ]);
    const visibleTree = filterVisibleKbTree(treeRows, (row) =>
      this.access.canReadPage(row, spaceAccess, actor.id),
    );
    const visibleById = new Map(visibleTree.map((row) => [row.id, row]));

    return {
      items: hits
        .filter((hit) => visibleById.has(hit.id))
        .map((hit) => ({
          id: hit.id,
          title: hit.title,
          status: hit.status as KbPageStatus,
          pathLabel: formatPathLabel(buildBreadcrumbsForNode(hit.id, visibleById)),
          snippet: buildKbSearchSnippet(hit.contentMarkdown, query.q),
          updatedAt: hit.updatedAt.toISOString(),
        })),
    };
  }
}
