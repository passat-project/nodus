import { Inject, Injectable, Optional } from '@nestjs/common';
import { CORRESPONDENCE_EVENTS, PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { LetterAttachmentsRepository } from '../letters/letter-attachments.repository.js';

/**
 * Обработчик очистки текстового кэша вложений писем при смене приватности проекта (ADR-0050, #1709).
 * Реагирует на перевод проекта в закрытый режим (`PROJECT_EVENTS.UPDATED`) и перенос письма
 * в секретный проект (`CORRESPONDENCE_EVENTS.LETTER_UPDATED` по `projectId`): очищает
 * `file_text_extracts`/`file_text_pages` и публикует `FILE_EVENTS.TEXT_PURGED` через `FILE_TEXT_PURGER`.
 */
@Injectable()
export class LetterProjectPrivacyHandler {
  /** Маркер для `EventDispatcher` (`collectDispatcherHandlers` читает `static readonly eventTypes`). */
  static readonly eventTypes = [
    PROJECT_EVENTS.UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
  ] as const;

  constructor(
    private readonly attachments: LetterAttachmentsRepository,
    private readonly logger: PinoLogger,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
    @Optional() @Inject(FILE_TEXT_PURGER) private readonly textPurger?: FileTextPurger,
  ) {
    this.logger.setContext(LetterProjectPrivacyHandler.name);
  }

  /** Обрабатывает смену видимости проекта или привязки письма к проекту и очищает кэш текста вложений. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!this.textPurger) return;
    if (event.type === PROJECT_EVENTS.UPDATED) {
      await this.handleProjectUpdated(event.payload);
      return;
    }
    if (event.type === CORRESPONDENCE_EVENTS.LETTER_UPDATED) {
      await this.handleLetterUpdated(event.payload);
      return;
    }
    if (event.type === CORRESPONDENCE_EVENTS.LETTER_REGISTERED) {
      await this.handleLetterRegistered(event.payload);
    }
  }

  /** При переводе проекта `open → secret` (или недоступности статуса — fail-closed) чистит кэш вложений его писем. */
  private async handleProjectUpdated(payload: Record<string, unknown>): Promise<void> {
    const projectId = nonEmptyString(payload['projectId']);
    if (!projectId) return;
    const fields = stringList(payload['fields']);
    if (
      fields.length > 0 &&
      !fields.includes('visibility') &&
      typeof payload['visibility'] !== 'string'
    ) {
      return;
    }
    if (await this.isOpenProject(projectId)) return;
    const fileIds = await this.attachments.findFileIdsByProjectId(projectId);
    await this.purge(fileIds, { projectId });
  }

  /** При переносе письма в секретный (или недоступный — fail-closed) проект чистит кэш его вложений. */
  private async handleLetterUpdated(payload: Record<string, unknown>): Promise<void> {
    const letterId = nonEmptyString(payload['letterId']);
    if (!letterId) return;
    const changes = Array.isArray(payload['changes'])
      ? (payload['changes'] as Array<{ field?: unknown; to?: unknown }>)
      : [];
    const projectChange = changes.find((c) => c?.field === 'projectId');
    if (!projectChange) return;
    const nextProjectId = nonEmptyString(projectChange.to);
    if (!nextProjectId) return;
    if (await this.isOpenProject(nextProjectId)) return;
    const fromPayload = stringList(payload['fileIds']);
    const fileIds =
      fromPayload.length > 0 ? fromPayload : await this.attachments.findFileIdsByLetterId(letterId);
    await this.purge(fileIds, { letterId, projectId: nextProjectId });
  }

  /** Defense-in-depth при регистрации письма с привязкой к секретному проекту (#1709). */
  private async handleLetterRegistered(payload: Record<string, unknown>): Promise<void> {
    const letterId = nonEmptyString(payload['letterId']);
    const projectId = nonEmptyString(payload['projectId']);
    if (!letterId || !projectId) return;
    if (await this.isOpenProject(projectId)) return;
    const fileIds = await this.attachments.findFileIdsByLetterId(letterId);
    await this.purge(fileIds, { letterId, projectId });
  }

  /** Проверяет, что проект гарантированно открытый (fail-closed при отсутствии порта/строки). */
  private async isOpenProject(projectId: string): Promise<boolean> {
    if (!this.projects) return false;
    const states = await this.projects.knowledgeStates([projectId]);
    const state = states.get(projectId);
    return state?.visibility === 'open';
  }

  /** Удаляет текстовый кэш указанных файлов через порт `FILE_TEXT_PURGER`. */
  private async purge(fileIds: readonly string[], meta: Record<string, string>): Promise<void> {
    if (!this.textPurger || fileIds.length === 0) return;
    const purged = await this.textPurger.purgeByFileIds(fileIds);
    this.logger.info(
      { ...meta, files: fileIds.length, purged },
      'Очищен текстовый кэш вложений писем после изменения приватности проекта',
    );
  }
}

/** Извлекает непустую строку из поля полезной нагрузки события. */
function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Извлекает список строковых значений из массива полезной нагрузки. */
function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
