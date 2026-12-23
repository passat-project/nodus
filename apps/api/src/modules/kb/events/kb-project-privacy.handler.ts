import { Inject, Injectable, Optional } from '@nestjs/common';
import { KB_EVENTS, PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { KbAccessRepository } from '../kb-access.repository.js';

/**
 * Обработчик очистки текстового кэша вложений БЗ при переходах в закрытое/непубличное состояние (ADR-0050, #1709).
 * Очищает извлечённый текст вложений при переводе проекта в секретный/архивный статус,
 * архивации БЗ или статьи, откате опубликованной статьи в черновик и переносе под неопубликованного предка.
 */
@Injectable()
export class KbProjectPrivacyHandler {
  /** Маркер для `EventDispatcher` (`collectDispatcherHandlers` читает строго `static readonly eventTypes`). */
  static readonly eventTypes = [
    PROJECT_EVENTS.UPDATED,
    KB_EVENTS.SPACE_ARCHIVED,
    KB_EVENTS.PAGE_ARCHIVED,
    KB_EVENTS.PAGE_UPDATED,
    KB_EVENTS.PAGE_MOVED,
  ] as const;

  constructor(
    private readonly repository: KbAccessRepository,
    private readonly logger: PinoLogger,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(FILE_TEXT_PURGER) private readonly textPurger?: FileTextPurger,
  ) {
    this.logger.setContext(KbProjectPrivacyHandler.name);
  }

  /** Маршрутизирует события проекта и БЗ в соответствующие сценарии очистки текстового кэша. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.textPurger) return;
    switch (event.type) {
      case PROJECT_EVENTS.UPDATED:
        await this.handleProjectUpdated(event.payload);
        return;
      case KB_EVENTS.SPACE_ARCHIVED: {
        const spaceId = nonEmptyString(event.payload['spaceId']);
        if (spaceId)
          await this.purge(await this.repository.findFileIdsBySpaceId(spaceId), { spaceId });
        return;
      }
      case KB_EVENTS.PAGE_ARCHIVED: {
        const pageId = nonEmptyString(event.payload['pageId']);
        if (pageId)
          await this.purge(await this.repository.findFileIdsByPageSubtree(pageId), { pageId });
        return;
      }
      case KB_EVENTS.PAGE_UPDATED:
        await this.handlePageUpdated(event.payload);
        return;
      case KB_EVENTS.PAGE_MOVED:
        await this.handlePageMoved(event.payload);
        return;
    }
  }

  /** Проверяет смену `visibility`/`status` проекта (fail-closed) и очищает кэш текста вложений его БЗ. */
  private async handleProjectUpdated(payload: Record<string, unknown>): Promise<void> {
    const projectId = nonEmptyString(payload['projectId']);
    if (!projectId) return;
    const rawFields = payload['fields'];
    const fields = Array.isArray(rawFields)
      ? rawFields.filter((f): f is string => typeof f === 'string')
      : [];
    const privacyTouched =
      fields.length === 0 ||
      fields.includes('visibility') ||
      fields.includes('status') ||
      fields.includes('archivedAt') ||
      typeof payload['visibility'] === 'string' ||
      typeof payload['archived'] === 'boolean';
    if (!privacyTouched) return;

    if (this.projects) {
      const states = await this.projects.knowledgeStates([projectId]);
      const state = states.get(projectId);
      if (state && state.visibility === 'open' && state.status !== 'archived') return;
    }
    const fileIds = await this.repository.findFileIdsByProjectId(projectId);
    await this.purge(fileIds, { projectId });
  }

  /** При откате статьи из опубликованного статуса в черновик/архив чистит кэш текста её поддерева. */
  private async handlePageUpdated(payload: Record<string, unknown>): Promise<void> {
    const pageId = nonEmptyString(payload['pageId']);
    if (!pageId) return;
    // Избегаем лишнего каскада `TEXT_PURGED` на каждое автосохранение черновика без смены статуса (#1709).
    if (payload['statusChanged'] === false) return;
    if (
      typeof payload['previousStatus'] === 'string' &&
      payload['previousStatus'] !== 'published'
    ) {
      return;
    }
    const status = await this.repository.findPageStatusById(pageId);
    if (status === 'published') return;
    await this.purge(await this.repository.findFileIdsByPageSubtree(pageId), { pageId });
  }

  /** При переносе статьи под чернового/архивного родителя чистит кэш текста её поддерева. */
  private async handlePageMoved(payload: Record<string, unknown>): Promise<void> {
    const pageId = nonEmptyString(payload['pageId']);
    if (!pageId) return;
    const ancestorsMap = await this.repository.findPageAncestorsByIds([pageId]);
    const ancestors = ancestorsMap.get(pageId) ?? [];
    if (!ancestors.some((a) => a.status !== 'published')) return;
    await this.purge(await this.repository.findFileIdsByPageSubtree(pageId), { pageId });
  }

  /** Удаляет кэш текста файлов через порт `FILE_TEXT_PURGER` с логированием. */
  private async purge(fileIds: readonly string[], meta: Record<string, string>): Promise<void> {
    if (!this.textPurger || fileIds.length === 0) return;
    const purged = await this.textPurger.purgeByFileIds(fileIds);
    this.logger.info(
      { ...meta, files: fileIds.length, purged },
      'Очищен текстовый кэш вложений БЗ после изменения приватности/статуса',
    );
  }
}

/** Извлекает непустую строку из полезной нагрузки события. */
function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}
