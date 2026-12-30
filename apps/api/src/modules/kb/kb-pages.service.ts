import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  KB_EVENTS,
  KB_LIMITS,
  type CreateKbPageInput,
  type KbPageBreadcrumb,
  type KbPageDetail,
  type KbPageKind,
  type KbSpaceAccessState,
  type KbTreeResponse,
  type UpdateKbPageInput,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { KbAccessRepository } from './kb-access.repository.js';
import { KbAccessService, type KbActor } from './kb-access.service.js';
import { KbAudienceService } from './kb-audience.service.js';
import { computeKbContentSha, filterVisibleKbTree } from './kb-content.utils.js';
import {
  assertEditablePageUnderLock,
  executeArchiveKbPage,
  executeDeleteKbPage,
  executeRestoreKbPage,
  type KbPageLifecycleDeps,
} from './kb-page-lifecycle.helper.js';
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
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Optional() private readonly audience?: KbAudienceService,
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

  /** Возвращает полную карточку страницы/папки с проверкой видимости всей цепочки предков. */
  async getPage(actor: KbActor, pageId: string): Promise<KbPageDetail> {
    const page = await this.repository.findById(pageId);
    if (!page) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(page.space, actor);
    if (!this.access.canReadPage(page, spaceAccess, actor.id)) {
      throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    }
    const breadcrumbs = await this.loadReadableBreadcrumbs(page.id, spaceAccess, actor.id);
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
      const freshSpace = await this.accessRepo.findSpaceForAccess(spaceId, tx);
      if (!freshSpace) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge base not found');
      if (freshSpace.archivedAt) {
        throw new DomainException(ErrorCode.KB_SPACE_ARCHIVED, 'Knowledge base is archived');
      }
      const total = await this.repository.countInSpace(spaceId, tx);
      if (total >= KB_LIMITS.spaceMaxPages) {
        throw new DomainException(ErrorCode.KB_SPACE_LIMIT, 'Knowledge base page limit reached');
      }

      const parentId = input.parentId ?? null;
      let parentAncestors: { status: string; authorId: string }[] = [];
      if (parentId) {
        const parent = await this.repository.findById(parentId, tx);
        if (!parent || parent.spaceId !== spaceId || parent.status === 'archived') {
          throw new DomainException(ErrorCode.KB_PARENT_INVALID, 'Invalid parent node');
        }
        const chain = await this.repository.ancestorChain(parentId, tx);
        if (chain.length + 1 > KB_LIMITS.treeMaxDepth) {
          throw new DomainException(ErrorCode.KB_DEPTH_LIMIT, 'Maximum tree depth exceeded');
        }
        parentAncestors = chain;
      }

      const siblings = await this.repository.listSiblingIds(tx, spaceId, parentId);
      const contentMarkdown = input.contentMarkdown;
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

      const routing =
        (await this.audience?.forPage(freshSpace, row, actor.id, tx, {
          ancestors: parentAncestors,
        })) ?? {};
      await this.eventBus.emit(
        tx,
        KB_EVENTS.PAGE_CREATED,
        { pageId: row.id, spaceId, affectedPageIds: [row.id], ...routing },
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
    // Активность куратора проверяем только при смене куратора, чтобы не блокировать правку статьи (#1873).
    if (input.curatorId && input.curatorId !== existing.curatorId) {
      await assertKbUserExists(this.users, input.curatorId);
    }

    const updated = await this.txRunner.run(async (tx) => {
      if (input.title !== undefined || input.status !== undefined) {
        await this.repository.lockSpaceTree(tx, existing.spaceId);
      }
      const locked = await this.repository.lockPage(tx, pageId);
      if (!locked) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');

      const current = assertEditablePageUnderLock(
        await this.repository.findById(pageId, tx),
        input.status,
      );

      if (input.expectedVersion !== undefined && locked.version !== input.expectedVersion) {
        const updaterRefs = await this.users.findRefs([locked.updatedById], tx);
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
      const statusChanged = input.status !== undefined && input.status !== current.status;
      // Признак смены заголовка/статуса самой страницы (не зависит от числа скрытых
      // потомков — исключает 1-битный оракул существования черновиков в WS, #2039).
      const affectsSubtree = plan.nextTitle !== current.title || statusChanged;
      if (affectsSubtree) {
        affectedPageIds = (await this.repository.subtreeWithDepth(tx, row.id)).map((i) => i.id);
      }
      const chain = this.audience ? await this.repository.ancestorChain(row.id, tx) : [];
      const routing =
        (await this.audience?.forPage(row.space, row, actor.id, tx, {
          previousStatus: current.status,
          ancestors: chain.slice(1),
        })) ?? {};
      await this.eventBus.emit(
        tx,
        plan.publishedJustNow ? KB_EVENTS.PAGE_PUBLISHED : KB_EVENTS.PAGE_UPDATED,
        {
          pageId: row.id,
          spaceId: row.spaceId,
          affectedPageIds,
          ...(affectsSubtree ? { affectsSubtree: true } : {}),
          previousStatus: current.status,
          statusChanged,
          ...routing,
        },
        { actorId: actor.id, aggregateType: 'kb_page', aggregateId: row.id },
      );
      return row;
    });
    return this.mapper.toPageDetail(updated, spaceAccess, await this.loadBreadcrumbs(updated.id));
  }

  /** Рекурсивно архивирует узел и всех его активных потомков с обновлением поиска. */
  async archivePage(actor: KbActor, pageId: string): Promise<KbPageDetail> {
    const { existing, spaceAccess } = await this.loadWritablePage(actor, pageId);
    const archived = await executeArchiveKbPage(this.lifecycleDeps(), actor, existing);
    const breadcrumbs = await this.loadBreadcrumbs(archived.id);
    return this.mapper.toPageDetail(archived, spaceAccess, breadcrumbs);
  }

  /** Восстанавливает узел из архива (при архивном родителе поднимает в корень базы). */
  async restorePage(actor: KbActor, pageId: string): Promise<KbPageDetail> {
    const { existing, spaceAccess } = await this.loadWritablePage(actor, pageId);
    const restored = await executeRestoreKbPage(this.lifecycleDeps(), actor, existing);
    const breadcrumbs = await this.loadBreadcrumbs(restored.id);
    return this.mapper.toPageDetail(restored, spaceAccess, breadcrumbs);
  }

  /** Удаляет пустой узел (`draft` или `archived`) и переводит осиротевшие файлы в корзину. */
  async deletePage(actor: KbActor, pageId: string): Promise<void> {
    const { existing } = await this.loadWritablePage(actor, pageId);
    await executeDeleteKbPage(this.lifecycleDeps(), actor, existing);
  }

  /** Собирает зависимости для хелперов жизненного цикла страниц БЗ. */
  private lifecycleDeps(): KbPageLifecycleDeps {
    return {
      repository: this.repository,
      txRunner: this.txRunner,
      eventBus: this.eventBus,
      storage: this.storage,
      audience: this.audience,
    };
  }

  /**
   * Загружает хлебные крошки от корня до узла `pageId` и проверяет видимость КАЖДОГО предка
   * (статья под скрытым чужим черновиком или архивным предком даёт 404).
   */
  async loadReadableBreadcrumbs(
    pageId: string,
    spaceAccess: KbSpaceAccessState,
    actorId: string,
  ): Promise<KbPageBreadcrumb[]> {
    const chain = await this.repository.ancestorChain(pageId);
    const ancestors = chain.slice(1);
    for (const ancestor of ancestors) {
      if (!this.access.canReadPage(ancestor, spaceAccess, actorId)) {
        throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
      }
    }
    return ancestors.reverse().map((item) => ({
      id: item.id,
      kind: item.kind as KbPageKind,
      title: item.title,
    }));
  }

  /** Загружает цепочку хлебных крошек от корня до узла `pageId` (для write-операций редактора). */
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

  /**
   * Загружает узел и проверяет право записи (`fresh: true`) без оракула существования скрытых узлов:
   * если актёр без `canEdit` обращается к невидимому чужому черновику/архиву (или узлу под ним) — 404.
   */
  async loadWritablePage(actor: KbActor, pageId: string) {
    const existing = await this.repository.findById(pageId);
    if (!existing) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(existing.space, actor, {
      fresh: true,
    });
    if (!spaceAccess.canEdit) {
      if (!this.access.canReadPage(existing, spaceAccess, actor.id)) {
        throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
      }
      await this.loadReadableBreadcrumbs(existing.id, spaceAccess, actor.id);
    }
    this.access.assertSpaceWritable(spaceAccess);
    return { existing, spaceAccess };
  }
}
