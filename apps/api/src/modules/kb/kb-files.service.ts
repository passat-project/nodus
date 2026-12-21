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
        const currentStatus = locked.status ?? page.status;
        if (currentStatus === 'archived') {
          throw new DomainException(ErrorCode.CONFLICT, 'Cannot upload file to archived page');
        }
        const count = await this.repository.countPageFiles(pageId, tx);
        if (count >= KB_LIMITS.pageMaxFiles) {
          throw new DomainException(ErrorCode.KB_FILE_LIMIT, 'Page reached maximum files limit');
        }
        const row = await this.repository.attachFile(tx, pageId, saved.fileId, actor.id);
        // ADR-0050 (#1246, #1709): фоновый OCR запускаем только для опубликованной статьи
        // с опубликованными предками в неархивной БЗ (и открытом неархивном проекте, fail-closed).
        const allowOcr = await this.isOcrAllowedForPage(tx, page, currentStatus);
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
          await this.eventBus?.emit(
            tx,
            KB_EVENTS.PAGE_UPDATED,
            { pageId, spaceId: page.spaceId },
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
   * Отвязывает файл от статьи и физически удаляет объект из `FILE_STORAGE`, если он был
   * привязан именно к этой статье (`deleted > 0`) и больше нигде в БЗ не используется.
   * Это предотвращает возврат доступа бывшему автору через owner-фолбэк `OfficeSessionService`.
   */
  async deleteFile(actor: KbActor, pageId: string, fileId: string): Promise<void> {
    const page = await this.loadWritablePage(actor, pageId);

    const shouldRemoveObject = await this.txRunner.run(async (tx) => {
      const deleted = await this.repository.detachFile(tx, pageId, fileId);
      if (deleted === 0) return false;
      // Снимаем отвязанный файл из `search_documents.attachment_file_ids` опубликованной статьи (#1250).
      if (page.status === 'published') {
        await this.eventBus?.emit(
          tx,
          KB_EVENTS.PAGE_UPDATED,
          { pageId, spaceId: page.spaceId },
          { actorId: actor.id, aggregateType: 'kb_page', aggregateId: pageId },
        );
      }
      const remaining = await this.repository.countFileBindings(tx, fileId);
      return remaining === 0;
    });

    if (shouldRemoveObject) {
      await this.storage.remove([fileId]).catch(() => undefined);
    }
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
  ): Promise<boolean> {
    if (currentStatus !== 'published' || Boolean(page.space.archivedAt)) return false;
    if (page.space.kind === 'project' || Boolean(page.space.projectId)) {
      if (!page.space.projectId || !this.projects) return false;
      const states = await this.projects.knowledgeStates([page.space.projectId], tx);
      const state = states.get(page.space.projectId);
      if (!state || state.visibility === 'secret' || state.status === 'archived') return false;
    }
    const chain = await this.repository.ancestorChain(page.id, tx);
    return chain.slice(1).every((ancestor) => ancestor.status === 'published');
  }
}
