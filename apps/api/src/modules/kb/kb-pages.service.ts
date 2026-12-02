import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  KB_EVENTS,
  KB_LIMITS,
  type CreateKbPageInput,
  type KbPageBreadcrumb,
  type KbPageDetail,
  type KbPageKind,
  type KbPageStatus,
  type KbSpaceSearchResponse,
  type KbTreeResponse,
  type SearchKbSpaceQuery,
  type UpdateKbPageInput,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { KbAccessRepository } from './kb-access.repository.js';
import { KbAccessService, type KbActor } from './kb-access.service.js';
import {
  buildBreadcrumbsForNode,
  buildKbSearchSnippet,
  computeKbContentSha,
  filterVisibleKbTree,
  formatPathLabel,
} from './kb-content.utils.js';
import { buildKbPageUpdatePlan } from './kb-page-update.helper.js';
import { KbPagesMapper } from './kb-pages.mapper.js';
import { KbPagesRepository } from './kb-pages.repository.js';
import { assertKbUserExists } from './kb-space-access.helper.js';

/**
 * Основной сервис страниц и папок базы знаний (#1208):
 * дерево, чтение статьи, создание, правка с оптимистичной блокировкой,
 * архивация/восстановление/удаление и поиск внутри базы.
 */
@Injectable()
export class KbPagesService {
  constructor(
    private readonly repository: KbPagesRepository,
    private readonly accessRepo: KbAccessRepository,
    private readonly access: KbAccessService,
    private readonly mapper: KbPagesMapper,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  /** Возвращает отфильтрованное по правам дерево узлов базы знаний. */
  async getTree(
    actor: KbActor,
    spaceId: string,
    includeArchived: boolean,
  ): Promise<KbTreeResponse> {
    const space = await this.accessRepo.findSpaceForAccess(spaceId);
    if (!space) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const spaceAccess = await this.access.resolveSpaceAccess(space, actor);
    this.access.assertSpaceReadable(spaceAccess);

    const rows = await this.repository.listTree(spaceId, includeArchived && spaceAccess.canEdit);
    const visible = filterVisibleKbTree(rows, (row) =>
      this.access.canReadPage(row, spaceAccess, actor.id),
    );
    return { spaceId, items: visible.map((row) => this.mapper.toTreeItem(row)) };
  }

  /** Возвращает полную карточку страницы/папки с крошками и подписанными файлами. */
  async getPage(actor: KbActor, pageId: string): Promise<KbPageDetail> {
    const page = await this.repository.findById(pageId);
    if (!page) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(page.space, actor);
    if (!this.access.canReadPage(page, spaceAccess, actor.id)) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    }
    const breadcrumbs = await this.loadBreadcrumbs(page.id);
    return this.mapper.toPageDetail(page, spaceAccess, breadcrumbs);
  }

  /** Создаёт папку или статью в базе знаний с ревизией `v1` и проверкой глубины/лимитов. */
  async createPage(
    actor: KbActor,
    spaceId: string,
    input: CreateKbPageInput,
  ): Promise<KbPageDetail> {
    const space = await this.accessRepo.findSpaceForAccess(spaceId);
    if (!space) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const spaceAccess = await this.access.resolveSpaceAccess(space, actor, { fresh: true });
    this.access.assertSpaceWritable(spaceAccess);

    if (input.kind === 'folder' && input.status === 'draft') {
      throw new DomainException(ErrorCode.KB_FOLDER_STATUS_INVALID, 'Folder cannot be draft');
    }
    const status: 'draft' | 'published' =
      input.kind === 'folder' ? 'published' : (input.status ?? 'published');

    if (input.curatorId) await assertKbUserExists(this.users, input.curatorId);

    const created = await this.txRunner.run(async (tx) => {
      await this.repository.lockSpaceTree(tx, spaceId);
      const total = await this.repository.countInSpace(spaceId, tx);
      if (total >= KB_LIMITS.spaceMaxPages) {
        throw new DomainException(ErrorCode.KB_SPACE_LIMIT, 'Knowledge base page limit reached');
      }

      const parentId = input.parentId ?? null;
      if (parentId) {
        const parent = await this.repository.findById(parentId, tx);
        if (!parent || parent.spaceId !== spaceId || parent.status === 'archived') {
          throw new DomainException(ErrorCode.KB_PARENT_INVALID, 'Invalid parent node');
        }
        const chain = await this.repository.ancestorChain(parentId, tx);
        if (chain.length + 1 > KB_LIMITS.treeMaxDepth) {
          throw new DomainException(ErrorCode.KB_DEPTH_LIMIT, 'Maximum tree depth exceeded');
        }
      }

      const siblings = await this.repository.listSiblingIds(tx, spaceId, parentId);
      const contentMarkdown = input.kind === 'folder' ? '' : input.contentMarkdown;
      const row = await this.repository.createWithRevision(tx, {
        spaceId,
        parentId,
        kind: input.kind,
        title: input.title,
        contentMarkdown,
        contentSha: computeKbContentSha(input.title, contentMarkdown),
        status,
        sortOrder: siblings.length,
        isPinned: input.isPinned,
        curatorId: input.curatorId ?? null,
        authorId: actor.id,
        publishedAt: status === 'published' ? new Date() : null,
      });

      await this.eventBus.emit(
        tx,
        KB_EVENTS.PAGE_CREATED,
        { pageId: row.id, spaceId, affectedPageIds: [row.id] },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: row.id },
      );
      return row;
    });

    const breadcrumbs = await this.loadBreadcrumbs(created.id);
    return this.mapper.toPageDetail(created, spaceAccess, breadcrumbs);
  }

  /** Обновляет статью или папку с проверкой `expectedVersion`, записью ревизии и событиями. */
  async updatePage(
    actor: KbActor,
    pageId: string,
    input: UpdateKbPageInput,
  ): Promise<KbPageDetail> {
    const { existing, spaceAccess } = await this.loadWritablePage(actor, pageId);

    if (existing.status === 'archived') {
      throw new DomainException(
        ErrorCode.CONFLICT,
        'Archived page must be restored before editing',
      );
    }
    if (existing.kind === 'folder' && input.status === 'draft') {
      throw new DomainException(ErrorCode.KB_FOLDER_STATUS_INVALID, 'Folder cannot be draft');
    }
    if (input.curatorId) await assertKbUserExists(this.users, input.curatorId);

    const updated = await this.txRunner.run(async (tx) => {
      const locked = await this.repository.lockPage(tx, pageId);
      if (!locked) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');

      const current = await this.repository.findById(pageId, tx);
      if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');

      if (input.expectedVersion !== undefined && locked.version !== input.expectedVersion) {
        const updaterRefs = await this.users.findRefs([locked.updatedById]);
        throw new DomainException(ErrorCode.KB_VERSION_CONFLICT, 'Page version conflict', {
          currentVersion: locked.version,
          updatedBy: updaterRefs[0]?.displayName ?? null,
          updatedAt: locked.updatedAt.toISOString(),
        });
      }

      const plan = buildKbPageUpdatePlan(current, locked.version, input, actor.id);
      const row = await this.repository.updateWithOptionalRevision(
        tx,
        pageId,
        plan.patch,
        plan.revision,
      );

      let affectedPageIds = [row.id];
      if (current.kind === 'folder' && plan.nextTitle !== current.title) {
        const subtree = await this.repository.subtreeWithDepth(tx, row.id);
        affectedPageIds = subtree.map((item) => item.id);
      }

      await this.eventBus.emit(
        tx,
        plan.publishedJustNow ? KB_EVENTS.PAGE_PUBLISHED : KB_EVENTS.PAGE_UPDATED,
        { pageId: row.id, spaceId: row.spaceId, affectedPageIds },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: row.id },
      );
      return row;
    });

    const breadcrumbs = await this.loadBreadcrumbs(updated.id);
    return this.mapper.toPageDetail(updated, spaceAccess, breadcrumbs);
  }

  /** Рекурсивно архивирует узел и всех его активных потомков с обновлением поиска. */
  async archivePage(actor: KbActor, pageId: string): Promise<KbPageDetail> {
    const { existing, spaceAccess } = await this.loadWritablePage(actor, pageId);

    const archived = await this.txRunner.run(async (tx) => {
      await this.repository.lockSpaceTree(tx, existing.spaceId);
      const subtree = await this.repository.subtreeWithDepth(tx, pageId);
      const affectedPageIds = subtree.map((item) => item.id);
      await this.repository.archiveMany(tx, affectedPageIds, actor.id);
      await this.eventBus.emit(
        tx,
        KB_EVENTS.PAGE_ARCHIVED,
        { pageId, spaceId: existing.spaceId, affectedPageIds },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: pageId },
      );
      const refreshed = await this.repository.findById(pageId, tx);
      if (!refreshed) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
      return refreshed;
    });

    const breadcrumbs = await this.loadBreadcrumbs(archived.id);
    return this.mapper.toPageDetail(archived, spaceAccess, breadcrumbs);
  }

  /** Восстанавливает узел из архива (при архивном родителе поднимает в корень базы). */
  async restorePage(actor: KbActor, pageId: string): Promise<KbPageDetail> {
    const { existing, spaceAccess } = await this.loadWritablePage(actor, pageId);

    const restored = await this.txRunner.run(async (tx) => {
      await this.repository.lockSpaceTree(tx, existing.spaceId);
      let nextParentId = existing.parentId;
      if (nextParentId) {
        const parent = await this.repository.findById(nextParentId, tx);
        if (!parent || parent.status === 'archived') nextParentId = null;
      }

      const row = await this.repository.updateWithOptionalRevision(tx, pageId, {
        parentId: nextParentId,
        status: 'published',
        archivedAt: null,
        publishedAt: existing.publishedAt ?? new Date(),
        updatedById: actor.id,
      });

      await this.eventBus.emit(
        tx,
        KB_EVENTS.PAGE_RESTORED,
        { pageId: row.id, spaceId: row.spaceId, affectedPageIds: [row.id] },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: row.id },
      );
      return row;
    });

    const breadcrumbs = await this.loadBreadcrumbs(restored.id);
    return this.mapper.toPageDetail(restored, spaceAccess, breadcrumbs);
  }

  /** Удаляет пустой узел в статусе `draft` или `archived`. */
  async deletePage(actor: KbActor, pageId: string): Promise<void> {
    const { existing } = await this.loadWritablePage(actor, pageId);

    if (existing.status === 'published') {
      throw new DomainException(
        ErrorCode.CONFLICT,
        'Published page must be archived before deletion',
      );
    }

    await this.txRunner.run(async (tx) => {
      await this.repository.lockSpaceTree(tx, existing.spaceId);
      const children = await this.repository.countChildren(pageId, tx);
      if (children > 0) {
        throw new DomainException(ErrorCode.KB_PAGE_NOT_EMPTY, 'Cannot delete node with children');
      }
      await this.repository.deleteById(tx, pageId);
      await this.eventBus.emit(
        tx,
        KB_EVENTS.PAGE_DELETED,
        { pageId, spaceId: existing.spaceId, affectedPageIds: [pageId] },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: pageId },
      );
    });
  }

  /** Ищет статьи внутри одной базы знаний с соблюдением прав на черновики и путями крошек. */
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
      this.repository.listTree(spaceId, true),
    ]);
    const byId = new Map(treeRows.map((row) => [row.id, row]));

    return {
      items: hits.map((hit) => ({
        id: hit.id,
        title: hit.title,
        status: hit.status as KbPageStatus,
        pathLabel: formatPathLabel(buildBreadcrumbsForNode(hit.id, byId)),
        snippet: buildKbSearchSnippet(hit.contentMarkdown, query.q),
        updatedAt: hit.updatedAt.toISOString(),
      })),
    };
  }

  /** Загружает цепочку хлебных крошек от корня до узла `pageId` (без него самого). */
  async loadBreadcrumbs(pageId: string): Promise<KbPageBreadcrumb[]> {
    const chain = await this.repository.ancestorChain(pageId);
    return chain
      .slice(1)
      .reverse()
      .map((item) => ({
        id: item.id,
        kind: item.kind as KbPageKind,
        title: item.title,
      }));
  }

  /** Загружает узел и проверяет права записи на его базу знаний (`fresh: true`). */
  private async loadWritablePage(actor: KbActor, pageId: string) {
    const existing = await this.repository.findById(pageId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(existing.space, actor, {
      fresh: true,
    });
    this.access.assertSpaceWritable(spaceAccess);
    return { existing, spaceAccess };
  }
}
