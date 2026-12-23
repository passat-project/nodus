import { ErrorCode, KB_EVENTS, type KbPageKind } from '@nodus/contracts';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { FileStorage } from '../../core/ports/file-storage.port.js';
import type { KbActor } from './kb-access.service.js';
import type { KbAudienceService } from './kb-audience.service.js';
import { runWithKbFileTrash } from './kb-file-trash.helper.js';
import type { KbPageRow, KbPagesRepository } from './kb-pages.repository.js';

/** Зависимости жизненного цикла страниц БЗ (архивация, восстановление, удаление). */
export interface KbPageLifecycleDeps {
  repository: KbPagesRepository;
  txRunner: TransactionRunner;
  eventBus: EventBus;
  storage: FileStorage;
  audience?: KbAudienceService;
}

/**
 * Проверяет перечитанную под блокировкой страницу БЗ: существование и отсутствие архива базы.
 */
export function assertUnlockedPageInActiveSpace(current: KbPageRow | null): KbPageRow {
  if (!current) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
  if (current.space.archivedAt) {
    throw new DomainException(ErrorCode.KB_SPACE_ARCHIVED, 'Knowledge base is archived');
  }
  return current;
}

/** Проверяет перечитанную страницу на допустимость редактирования (не в архиве, папка не draft). */
export function assertEditablePageUnderLock(
  current: KbPageRow | null,
  nextStatus?: string,
  kindCheck?: KbPageKind,
): KbPageRow {
  const page = assertUnlockedPageInActiveSpace(current);
  if (page.status === 'archived') {
    throw new DomainException(ErrorCode.CONFLICT, 'Archived page must be restored before editing');
  }
  if ((kindCheck ?? page.kind) === 'folder' && nextStatus === 'draft') {
    throw new DomainException(ErrorCode.KB_FOLDER_STATUS_INVALID, 'Folder cannot be draft');
  }
  return page;
}

/** Рекурсивно архивирует страницу/папку и всё поддерево под `lockSpaceTree`. */
export async function executeArchiveKbPage(
  deps: KbPageLifecycleDeps,
  actor: KbActor,
  existing: KbPageRow,
): Promise<KbPageRow> {
  return deps.txRunner.run(async (tx) => {
    await deps.repository.lockSpaceTree(tx, existing.spaceId);
    const current = assertUnlockedPageInActiveSpace(
      await deps.repository.findById(existing.id, tx),
    );
    const chain = deps.audience ? await deps.repository.ancestorChain(existing.id, tx) : [];
    const subtree = await deps.repository.subtreeWithDepth(tx, existing.id);
    const affectedPageIds = subtree.map((item) => item.id);
    await deps.repository.archiveMany(tx, affectedPageIds, actor.id);
    const refreshed = await deps.repository.findById(existing.id, tx);
    if (!refreshed) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const routing =
      (await deps.audience?.forPage(refreshed.space, refreshed, actor.id, tx, {
        previousStatus: current.status,
        ancestors: chain.slice(1),
      })) ?? {};
    await deps.eventBus.emit(
      tx,
      KB_EVENTS.PAGE_ARCHIVED,
      { pageId: existing.id, spaceId: current.spaceId, affectedPageIds, ...routing },
      { actorId: actor.id, aggregateType: 'kb_page', aggregateId: existing.id },
    );
    return refreshed;
  });
}

/** Восстанавливает архивный узел под `lockSpaceTree` с проверкой `status === 'archived'`. */
export async function executeRestoreKbPage(
  deps: KbPageLifecycleDeps,
  actor: KbActor,
  existing: KbPageRow,
): Promise<KbPageRow> {
  if (existing.status !== 'archived') {
    throw new DomainException(ErrorCode.CONFLICT, 'Only archived page can be restored');
  }
  return deps.txRunner.run(async (tx) => {
    await deps.repository.lockSpaceTree(tx, existing.spaceId);
    const current = assertUnlockedPageInActiveSpace(
      await deps.repository.findById(existing.id, tx),
    );
    if (current.status !== 'archived') {
      throw new DomainException(ErrorCode.CONFLICT, 'Only archived page can be restored');
    }
    let nextParentId = current.parentId;
    if (nextParentId) {
      const parent = await deps.repository.findById(nextParentId, tx);
      if (!parent || parent.status === 'archived') nextParentId = null;
    }

    const row = await deps.repository.updateWithOptionalRevision(tx, existing.id, {
      parentId: nextParentId,
      status: 'published',
      archivedAt: null,
      publishedAt: current.publishedAt ?? new Date(),
      updatedById: actor.id,
    });
    const chain = deps.audience ? await deps.repository.ancestorChain(row.id, tx) : [];
    const routing =
      (await deps.audience?.forPage(row.space, row, actor.id, tx, {
        previousStatus: current.status,
        ancestors: chain.slice(1),
      })) ?? {};
    await deps.eventBus.emit(
      tx,
      KB_EVENTS.PAGE_RESTORED,
      { pageId: row.id, spaceId: row.spaceId, affectedPageIds: [row.id], ...routing },
      { actorId: actor.id, aggregateType: 'kb_page', aggregateId: row.id },
    );
    return row;
  });
}

/** Удаляет пустой черновик или архивный узел атомарно с переносом осиротевших файлов в корзину. */
export async function executeDeleteKbPage(
  deps: KbPageLifecycleDeps,
  actor: KbActor,
  existing: KbPageRow,
): Promise<void> {
  if (existing.status === 'published') {
    throw new DomainException(
      ErrorCode.CONFLICT,
      'Published page must be archived before deletion',
    );
  }
  const candidateFileIds =
    typeof deps.repository.listExclusivePageFileIds === 'function'
      ? await deps.repository.listExclusivePageFileIds(existing.id)
      : [];

  await runWithKbFileTrash(
    { txRunner: deps.txRunner, storage: deps.storage },
    {
      candidateFileIds,
      actorId: actor.id,
      mutate: async (tx: TransactionClient) => {
        await deps.repository.lockSpaceTree(tx, existing.spaceId);
        // Сериализуем удаление страницы с `KbFilesService.uploadFile` (`lockPage`),
        // чтобы параллельная загрузка файла не ушла в `ON DELETE CASCADE` мимо `orphanedFileIds` (#1709).
        const locked = await deps.repository.lockPage(tx, existing.id);
        if (!locked) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
        const current = assertUnlockedPageInActiveSpace(
          await deps.repository.findById(existing.id, tx),
        );
        if (current.status === 'published') {
          throw new DomainException(
            ErrorCode.CONFLICT,
            'Published page must be archived before deletion',
          );
        }
        const children = await deps.repository.countChildren(existing.id, tx);
        if (children > 0) {
          throw new DomainException(
            ErrorCode.KB_PAGE_NOT_EMPTY,
            'Cannot delete node with children',
          );
        }
        const chain = deps.audience ? await deps.repository.ancestorChain(existing.id, tx) : [];
        const pageFileIds = await deps.repository.listPageFileIds(tx, existing.id);
        await deps.repository.deleteById(tx, existing.id);
        const stillBound = await deps.repository.findBoundFileIds(tx, pageFileIds);
        const routing =
          (await deps.audience?.forPage(current.space, current, actor.id, tx, {
            previousStatus: current.status,
            ancestors: chain.slice(1),
          })) ?? {};
        await deps.eventBus.emit(
          tx,
          KB_EVENTS.PAGE_DELETED,
          {
            pageId: existing.id,
            spaceId: current.spaceId,
            affectedPageIds: [existing.id],
            ...routing,
          },
          { actorId: actor.id, aggregateType: 'kb_page', aggregateId: existing.id },
        );
        return {
          result: undefined,
          orphanedFileIds: pageFileIds.filter((id) => !stillBound.has(id)),
        };
      },
    },
  );
}
