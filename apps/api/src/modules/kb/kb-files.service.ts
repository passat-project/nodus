import type { Readable } from 'node:stream';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  FILE_EVENTS,
  KB_EVENTS,
  KB_FILE_TOKEN_PREFIX,
  KB_LIMITS,
  type KbPageAttachment,
} from '@nodus/contracts';

import { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../core/ports/file-storage.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { KbAccessService, type KbActor } from './kb-access.service.js';
import { KbAudienceService } from './kb-audience.service.js';
import { runWithKbFileTrash } from './kb-file-trash.helper.js';
import { KbPagesRepository } from './kb-pages.repository.js';

/** Входные метаданные загружаемого файла/изображения статьи БЗ. */
export interface UploadKbFileInput {
  name: string;
  mime: string;
  size: number;
}

/**
 * Сервис вложений и изображений статей БЗ (#1208, ADR-0013).
 *
 * `kb_page_files` пополняется ИСКЛЮЧИТЕЛЬНО этим сервисом при реальной загрузке,
 * что исключает IDOR через подстановку чужих `nodus-file://` в Markdown.
 */
@Injectable()
export class KbFilesService {
  constructor(
    private readonly repository: KbPagesRepository,
    private readonly access: KbAccessService,
    private readonly txRunner: TransactionRunner,
    private readonly signedUrls: SignedUrlService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() private readonly audience?: KbAudienceService,
  ) {}

  /** Загружает файл в `FILE_STORAGE` и привязывает его к статье в `kb_page_files`. */
  async uploadFile(
    actor: KbActor,
    pageId: string,
    input: UploadKbFileInput,
    content: Readable,
  ): Promise<KbPageAttachment> {
    if (input.size > KB_LIMITS.fileMaxBytes) {
      throw new DomainException(
        ErrorCode.KB_FILE_TOO_LARGE,
        'File exceeds maximum allowed size for knowledge base',
        { maxBytes: KB_LIMITS.fileMaxBytes },
        413,
      );
    }

    const page = await this.loadWritablePage(actor, pageId);

    if (page.status === 'archived') {
      throw new DomainException(ErrorCode.CONFLICT, 'Cannot upload file to archived page');
    }

    const existingCount = await this.repository.countPageFiles(pageId);
    if (existingCount >= KB_LIMITS.pageMaxFiles) {
      throw new DomainException(
        ErrorCode.KB_FILE_LIMIT,
        'Page reached maximum attached files limit',
        { maxFiles: KB_LIMITS.pageMaxFiles },
      );
    }

    const saved = await this.storage.save(
      {
        ownerId: actor.id,
        name: input.name,
        mime: input.mime,
        size: input.size,
      },
      content,
    );

    try {
      const bound = await this.txRunner.run(async (tx) => {
        const locked = await this.repository.lockPage(tx, pageId);
        if (!locked) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
        const current = (await this.repository.findById(pageId, tx)) ?? page;
        if (current.space.archivedAt) {
          throw new DomainException(ErrorCode.KB_SPACE_ARCHIVED, 'Knowledge base is archived');
        }
        const currentStatus = locked.status ?? current.status;
        if (currentStatus === 'archived') {
          throw new DomainException(ErrorCode.CONFLICT, 'Cannot upload file to archived page');
        }
        const count = await this.repository.countPageFiles(pageId, tx);
        if (count >= KB_LIMITS.pageMaxFiles) {
          throw new DomainException(ErrorCode.KB_FILE_LIMIT, 'Page reached maximum files limit');
        }
        const row = await this.repository.attachFile(tx, pageId, saved.fileId, actor.id);
        const ancestors =
          currentStatus === 'published'
            ? (await this.repository.ancestorChain(pageId, tx)).slice(1)
            : [];
        // ADR-0050 (#1246, #1709): фоновый OCR запускаем только для опубликованной статьи
        // с опубликованными предками в неархивной БЗ (и открытом неархивном проекте, fail-closed).
        const allowOcr = await this.isOcrAllowedForPage(tx, current, currentStatus, ancestors);
        if (allowOcr) {
          await this.eventBus?.emit(
            tx,
            FILE_EVENTS.OCR_REQUESTED,
            { fileId: saved.fileId, sourceKind: 'document' },
            { aggregateType: 'file', aggregateId: saved.fileId },
          );
        }
        // Для опубликованной статьи обновляем `search_documents.attachment_file_ids` сразу (#1250).
        if (currentStatus === 'published') {
          const routing =
            (await this.audience?.forPage(
              current.space,
              { status: currentStatus, authorId: current.authorId },
              actor.id,
              tx,
              { previousStatus: currentStatus, ancestors },
            )) ?? {};
          await this.eventBus?.emit(
            tx,
            KB_EVENTS.PAGE_UPDATED,
            { pageId, spaceId: current.spaceId, ...routing },
            { actorId: actor.id, aggregateType: 'kb_page', aggregateId: pageId },
          );
        }
        return row;
      });

      return {
        fileId: saved.fileId,
        token: `${KB_FILE_TOKEN_PREFIX}${saved.fileId}`,
        name: input.name,
        mime: input.mime,
        size: input.size,
        url: this.signedUrls.fileContentUrl(saved.fileId),
        createdAt: bound.createdAt.toISOString(),
      };
    } catch (error) {
      // При откате транзакции БД удаляем осиротевший объект из хранилища (best-effort).
      await this.storage.remove([saved.fileId]).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Отвязывает файл от статьи и атомарно переводит объект в корзину `FILE_STORAGE.trash`,
   * если он был привязан к этой статье и больше нигде в БЗ не используется (#1709).
   */
  async deleteFile(actor: KbActor, pageId: string, fileId: string): Promise<void> {
    const page = await this.loadWritablePage(actor, pageId);
    if (page.status === 'archived') {
      throw new DomainException(ErrorCode.CONFLICT, 'Cannot delete file from archived page');
    }

    await runWithKbFileTrash(
      { txRunner: this.txRunner, storage: this.storage },
      {
        candidateFileIds: [fileId],
        actorId: actor.id,
        mutate: async (tx) => {
          const locked = await this.repository.lockPage(tx, pageId);
          if (!locked) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
          const current = (await this.repository.findById(pageId, tx)) ?? page;
          if (current.space.archivedAt) {
            throw new DomainException(ErrorCode.KB_SPACE_ARCHIVED, 'Knowledge base is archived');
          }
          const currentStatus = locked.status ?? current.status;
          if (currentStatus === 'archived') {
            throw new DomainException(ErrorCode.CONFLICT, 'Cannot delete file from archived page');
          }
          const deleted = await this.repository.detachFile(tx, pageId, fileId);
          if (deleted === 0) return { result: undefined, orphanedFileIds: [] };
          // Снимаем отвязанный файл из `search_documents.attachment_file_ids` опубликованной статьи (#1250).
          if (currentStatus === 'published') {
            const chain = this.audience ? await this.repository.ancestorChain(pageId, tx) : [];
            const routing =
              (await this.audience?.forPage(
                current.space,
                { status: currentStatus, authorId: current.authorId },
                actor.id,
                tx,
                { previousStatus: currentStatus, ancestors: chain.slice(1) },
              )) ?? {};
            await this.eventBus?.emit(
              tx,
              KB_EVENTS.PAGE_UPDATED,
              { pageId, spaceId: current.spaceId, ...routing },
              { actorId: actor.id, aggregateType: 'kb_page', aggregateId: pageId },
            );
          }
          const remaining = await this.repository.countFileBindings(tx, fileId);
          return { result: undefined, orphanedFileIds: remaining === 0 ? [fileId] : [] };
        },
      },
    );
  }

  /** Загружает страницу и проверяет право записи без оракула существования скрытых черновиков/архивов. */
  private async loadWritablePage(actor: KbActor, pageId: string) {
    const page = await this.repository.findById(pageId);
    if (!page) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    const spaceAccess = await this.access.resolveSpaceAccess(page.space, actor, { fresh: true });
    if (!spaceAccess.canEdit) {
      const chain = await this.repository.ancestorChain(page.id);
      const visible =
        this.access.canReadPage(page, spaceAccess, actor.id) &&
        chain
          .slice(1)
          .every((ancestor) => this.access.canReadPage(ancestor, spaceAccess, actor.id));
      if (!visible) throw new DomainException(ErrorCode.NOT_FOUND, 'Knowledge page not found');
    }
    this.access.assertSpaceWritable(spaceAccess);
    return page;
  }

  /** Проверяет допустимость запуска фонового OCR для вложения статьи (ADR-0050, fail-closed, #1709). */
  private async isOcrAllowedForPage(
    tx: Parameters<KbPagesRepository['ancestorChain']>[1],
    page: {
      id: string;
      space: { kind: string; projectId: string | null; archivedAt: Date | null };
    },
    currentStatus: string,
    ancestors: readonly { status: string }[],
  ): Promise<boolean> {
    if (currentStatus !== 'published' || Boolean(page.space.archivedAt)) return false;
    if (page.space.kind === 'project' || Boolean(page.space.projectId)) {
      if (!page.space.projectId || !this.projects) return false;
      const states = await this.projects.knowledgeStates([page.space.projectId], tx);
      const state = states.get(page.space.projectId);
      if (!state || state.visibility === 'secret' || state.status === 'archived') return false;
    }
    return ancestors.every((ancestor) => ancestor.status === 'published');
  }
}
