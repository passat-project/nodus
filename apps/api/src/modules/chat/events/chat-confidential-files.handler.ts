import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  CORRESPONDENCE_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';

/** Причина очистки кэша текста вложений чата по ADR-0050 для структурированного лога. */
type PurgeReason =
  | 'letter_confidential'
  | 'letter_deleted'
  | 'task_confidential'
  | 'task_deleted'
  | 'project_secret';

/**
 * Определяет, свидетельствует ли payload `correspondence.letter_updated` о
 * переводе письма в конфиденциальный режим:
 * - при наличии массива `changes` проверяет только явный переход
 *   `{ field: 'confidential', to: true | 'true' }` (обычный PATCH уже
 *   конфиденциального письма не триггерит лишний `file.text_purged`);
 * - флаг верхнего уровня `payload.confidential === true` используется
 *   только как fallback для событий без массива `changes`.
 */
function isLetterMarkedConfidential(payload: Record<string, unknown>): boolean {
  if (Array.isArray(payload.changes)) {
    return payload.changes.some((entry) => {
      if (!entry || typeof entry !== 'object') return false;
      const change = entry as { field?: unknown; to?: unknown };
      return change.field === 'confidential' && (change.to === true || change.to === 'true');
    });
  }
  return payload.confidential === true;
}

/**
 * Единый обработчик зачистки кэша текста и OCR-страниц вложений чатов писем,
 * задач и секретных проектов по ADR-0050 (I3/I6/I9, #1709).
 */
@Injectable()
export class ChatConfidentialFilesHandler implements DomainEventHandler<Record<string, unknown>> {
  /** События жизненного цикла писем, задач и проектов, требующие проверки очистки вложений чата. */
  static readonly eventTypes = [
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_DELETED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.DELETED,
    PROJECT_EVENTS.UPDATED,
  ] as const;

  constructor(
    private readonly repository: LetterChatFileAccessRepository,
    @Inject(FILE_TEXT_PURGER) private readonly purger: FileTextPurger,
    @Inject(TASK_CHAT_READER) private readonly tasks: TaskChatReader,
    private readonly logger: PinoLogger,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {
    this.logger.setContext(ChatConfidentialFilesHandler.name);
  }

  /** Маршрутизирует доменное событие в очистку вложений беседы письма, задачи или проекта. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload ?? {};

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED) {
      if (typeof payload.letterId === 'string') {
        await this.purgeLetterAttachments(payload.letterId, 'letter_deleted');
      }
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_UPDATED) {
      if (typeof payload.letterId !== 'string') return;
      if (isLetterMarkedConfidential(payload)) {
        await this.purgeLetterAttachments(payload.letterId, 'letter_confidential');
        return;
      }
      // Перенос письма в секретный проект: очищаем текст вложений его беседы (ADR-0050, #1709, #1711).
      const changes = Array.isArray(payload.changes)
        ? (payload.changes as Array<{ field?: unknown; to?: unknown }>)
        : [];
      const projectChange = changes.find((c) => c.field === 'projectId');
      const targetProjectId =
        projectChange && typeof projectChange.to === 'string' && projectChange.to.length > 0
          ? projectChange.to
          : Array.isArray(payload.fields) &&
              payload.fields.includes('projectId') &&
              typeof payload.projectId === 'string' &&
              payload.projectId.length > 0
            ? payload.projectId
            : null;
      if (targetProjectId) {
        const states = this.projects
          ? await this.projects.knowledgeStates([targetProjectId])
          : null;
        if (!states || states.get(targetProjectId)?.visibility !== 'open') {
          await this.purgeLetterAttachments(payload.letterId, 'project_secret');
        }
      }
      return;
    }

    if (event.type === TASK_EVENTS.DELETED) {
      if (typeof payload.taskId === 'string') {
        await this.purgeTaskAttachments(payload.taskId, 'task_deleted');
      }
      return;
    }

    if (event.type === TASK_EVENTS.UPDATED) {
      await this.handleTaskUpdated(payload);
      return;
    }

    if (event.type === PROJECT_EVENTS.UPDATED) {
      await this.handleProjectUpdated(payload);
    }
  }

  /** Проверяет включение конфиденциальности или перенос задачи в секретный проект (#1709). */
  private async handleTaskUpdated(payload: Record<string, unknown>): Promise<void> {
    const taskId = payload.taskId;
    if (typeof taskId !== 'string') return;

    if (payload.confidential === true) {
      await this.purgeTaskAttachments(taskId, 'task_confidential');
      return;
    }

    const fields = payload.fields;
    if (
      !Array.isArray(fields) ||
      (!fields.includes('confidential') && !fields.includes('projectId'))
    ) {
      return;
    }

    if (this.tasks.confidentialTaskIds) {
      const denied = await this.tasks.confidentialTaskIds([taskId]);
      if (!denied.has(taskId)) return;
    }
    await this.purgeTaskAttachments(taskId, 'task_confidential');
  }

  /** При переводе проекта в `secret` сносит кэш текста и голосовые расшифровки проектных чатов (ADR-0050, #1709, #1711). */
  private async handleProjectUpdated(payload: Record<string, unknown>): Promise<void> {
    const projectId = payload.projectId;
    if (typeof projectId !== 'string') return;
    const fields = payload.fields;
    const visibilityTouched =
      (Array.isArray(fields) && fields.includes('visibility')) ||
      typeof payload.visibility === 'string';
    if (!visibilityTouched) return;

    if (this.projects) {
      const states = await this.projects.knowledgeStates([projectId]);
      if (states.get(projectId)?.visibility === 'open') return;
    }
    if (typeof this.repository.clearVoiceTranscriptsByProjectId === 'function') {
      await this.repository.clearVoiceTranscriptsByProjectId(projectId);
    }
    if (typeof this.repository.fileIdsByProjectId === 'function') {
      const fileIds = await this.repository.fileIdsByProjectId(projectId);
      await this.purgeFiles(fileIds, 'project_secret', projectId);
    }
  }

  /** Сносит текст всех вложений и голосовые расшифровки беседы указанного письма (ADR-0050, #1711). */
  private async purgeLetterAttachments(letterId: string, reason: PurgeReason): Promise<void> {
    if (typeof this.repository.clearVoiceTranscriptsByLetterId === 'function') {
      await this.repository.clearVoiceTranscriptsByLetterId(letterId);
    }
    const fileIds = await this.repository.fileIdsByLetterId(letterId);
    await this.purgeFiles(fileIds, reason, letterId);
  }

  /** Сносит текст всех вложений и голосовые расшифровки беседы указанной задачи (ADR-0050, #1711). */
  private async purgeTaskAttachments(taskId: string, reason: PurgeReason): Promise<void> {
    if (typeof this.repository.clearVoiceTranscriptsByTaskId === 'function') {
      await this.repository.clearVoiceTranscriptsByTaskId(taskId);
    }
    const fileIds = await this.repository.fileIdsByTaskId(taskId);
    await this.purgeFiles(fileIds, reason, taskId);
  }

  /** Делегирует атомарное удаление и публикацию `file.text_purged` при непустом списке файлов. */
  private async purgeFiles(
    fileIds: readonly string[],
    reason: PurgeReason,
    entityId: string,
  ): Promise<void> {
    if (fileIds.length === 0) return;
    const removed = await this.purger.purgeByFileIds(fileIds);
    this.logger.info(
      { reason, entityId, files: fileIds.length, removed },
      'Очищен кэш текста вложений беседы (ADR-0050)',
    );
  }
}
