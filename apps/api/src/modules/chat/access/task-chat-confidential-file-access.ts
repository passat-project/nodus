import { Inject, Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../../core/ports/file-access.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';

/**
 * Контрибьютор приватности текста вложений из чатов конфиденциальных задач (#1264, ADR-0050):
 * - не мешает участникам беседы задачи просматривать/скачивать файл (`deny` не выставляется),
 *   но поднимает вето `textDenied: true` для ИИ и `GET /files/:id/text`;
 * - в фоновом OCR (`isTextDenied`) запрещает извлечение, распознавание и хранение текста
 *   at rest, если файл прикреплён в беседе конфиденциальной или удалённой задачи.
 */
@Injectable()
export class TaskChatConfidentialFileAccess implements FileAccessContributor {
  /** Маркер контекста для `FileAccessRegistry` (DiscoveryService). */
  static readonly fileAccessContext = 'chat_task_confidential';
  readonly fileAccessContext = TaskChatConfidentialFileAccess.fileAccessContext;

  constructor(
    private readonly repository: LetterChatFileAccessRepository,
    @Inject(TASK_CHAT_READER) private readonly tasks: TaskChatReader,
  ) {}

  async check(fileId: string): Promise<FileAccessDecision | null> {
    if (!(await this.isTextDenied(fileId))) return null;
    // Только вето `textDenied` поверх прав чата — просмотр файла участникам сохраняется.
    return { canView: false, canEdit: false, textDenied: true };
  }

  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const taskIds = tx
      ? await this.repository.taskIdsByFileId(fileId, tx)
      : await this.repository.taskIdsByFileId(fileId);
    if (taskIds.length === 0) return false;
    // ADR-0050 fail-closed: если метод проверки конфиденциальности недоступен при наличии задач — запрещаем.
    if (!this.tasks.confidentialTaskIds) return true;
    const denied = tx
      ? await this.tasks.confidentialTaskIds(taskIds, tx)
      : await this.tasks.confidentialTaskIds(taskIds);
    return denied.size > 0;
  }
}
