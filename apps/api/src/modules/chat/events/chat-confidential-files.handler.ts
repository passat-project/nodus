import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  CORRESPONDENCE_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import {
  FILE_TEXT_PURGER,
  type FileTextPurger,
} from '../../../core/ports/file-text-purger.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';

/** Причина очистки кэша текста вложений чата по ADR-0050 для структурированного лога. */
type PurgeReason = 'letter_confidential' | 'letter_deleted' | 'task_confidential' | 'task_deleted';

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
 * Единый обработчик зачистки кэша текста и OCR-страниц вложений чатов писем и
 * задач по ADR-0050 (I3/I6/I9): при удалении письма/задачи или включении флага
 * конфиденциальности выбирает все уникальные `fileId` из `message_attachments`
 * соответствующей беседы и вызывает `FILE_TEXT_PURGER.purgeByFileIds`, который
 * атомарно сносит `file_text_extracts` + `file_text_pages` и публикует
 * `file.text_purged` (синхронно очищая `search_chunks` и пересланные копии).
 *
 * Работает независимо от фичефлага `chat` и синхронизации состава беседы.
 */
@Injectable()
export class ChatConfidentialFilesHandler implements DomainEventHandler<Record<string, unknown>> {
  /** События жизненного цикла писем и задач, требующие проверки очистки вложений чата. */
  static readonly eventTypes = [
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_DELETED,
    TASK_EVENTS.UPDATED,
    TASK_EVENTS.DELETED,
  ] as const;

  constructor(
    private readonly repository: LetterChatFileAccessRepository,
    @Inject(FILE_TEXT_PURGER) private readonly purger: FileTextPurger,
    @Inject(TASK_CHAT_READER) private readonly tasks: TaskChatReader,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ChatConfidentialFilesHandler.name);
  }

  /** Маршрутизирует доменное событие в очистку вложений беседы письма или задачи. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const payload = event.payload ?? {};

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_DELETED) {
      if (typeof payload.letterId === 'string') {
        await this.purgeLetterAttachments(payload.letterId, 'letter_deleted');
      }
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_UPDATED) {
      if (typeof payload.letterId === 'string' && isLetterMarkedConfidential(payload)) {
        await this.purgeLetterAttachments(payload.letterId, 'letter_confidential');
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
    }
  }

  /** Проверяет включение конфиденциальности задачи и сносит текст вложений её беседы. */
  private async handleTaskUpdated(payload: Record<string, unknown>): Promise<void> {
    const taskId = payload.taskId;
    if (typeof taskId !== 'string') return;

    if (payload.confidential === true) {
      await this.purgeTaskAttachments(taskId, 'task_confidential');
      return;
    }

    const fields = payload.fields;
    if (!Array.isArray(fields) || !fields.includes('confidential')) return;

    // При изменении поля `confidential` без булева значения в payload перепроверяем
    // актуальный статус задачи через read-порт (fail-closed при отсутствии метода).
    if (this.tasks.confidentialTaskIds) {
      const denied = await this.tasks.confidentialTaskIds([taskId]);
      if (!denied.has(taskId)) return;
    }
    await this.purgeTaskAttachments(taskId, 'task_confidential');
  }

  /** Сносит текст всех вложений беседы указанного письма через `FILE_TEXT_PURGER`. */
  private async purgeLetterAttachments(letterId: string, reason: PurgeReason): Promise<void> {
    const fileIds = await this.repository.fileIdsByLetterId(letterId);
    await this.purgeFiles(fileIds, reason, letterId);
  }

  /** Сносит текст всех вложений беседы указанной задачи через `FILE_TEXT_PURGER`. */
  private async purgeTaskAttachments(taskId: string, reason: PurgeReason): Promise<void> {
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
