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

  /** Батчевая проверка приватности пачки файлов вложений бесед задач без N+1 (W11-08, #1709). */
  async textDeniedFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return new Set();
    if (typeof this.repository.taskIdsByFileIds !== 'function') {
      const denied = new Set<string>();
      for (const id of unique) {
        if (await this.isTextDenied(id, tx)) denied.add(id);
      }
      return denied;
    }
    const byFile = await this.repository.taskIdsByFileIds(unique, tx);
    if (byFile.size === 0) return new Set();
    if (!this.tasks.confidentialTaskIds) return new Set(byFile.keys());
    const allTaskIds = [...new Set([...byFile.values()].flat())];
    const deniedTasks = tx
      ? await this.tasks.confidentialTaskIds(allTaskIds, tx)
      : await this.tasks.confidentialTaskIds(allTaskIds);
    const result = new Set<string>();
    for (const [fileId, taskIds] of byFile) {
      if (taskIds.some((id) => deniedTasks.has(id))) result.add(fileId);
    }
    return result;
  }
}
