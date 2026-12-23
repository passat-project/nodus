import { Inject, Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  FileAccessContributor,
  FileAccessDecision,
} from '../../../core/ports/file-access.port.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';

/**
 * Контрибьютор приватности текста вложений из чатов конфиденциальных писем (#1250, ADR-0050):
 * - не мешает участникам беседы письма просматривать/скачивать файл (`deny` не выставляется),
 *   но поднимает вето `textDenied: true` для ИИ и `GET /files/:id/text`;
 * - в фоновом OCR (`isTextDenied`) запрещает извлечение, распознавание и хранение текста
 *   at rest, если файл прикреплён в беседе конфиденциального или удалённого письма.
 */
@Injectable()
export class LetterChatConfidentialFileAccess implements FileAccessContributor {
  /** Маркер контекста для `FileAccessRegistry` (DiscoveryService). */
  static readonly fileAccessContext = 'chat_letter_confidential';
  readonly fileAccessContext = LetterChatConfidentialFileAccess.fileAccessContext;

  constructor(
    private readonly repository: LetterChatFileAccessRepository,
    @Inject(LETTER_CHAT_READER) private readonly letters: LetterChatReader,
  ) {}

  async check(fileId: string): Promise<FileAccessDecision | null> {
    if (!(await this.isTextDenied(fileId))) return null;
    // Не даём ни прав просмотра, ни deny — только вето textDenied поверх прав чата.
    return { canView: false, canEdit: false, textDenied: true };
  }

  async isTextDenied(fileId: string, tx?: TransactionClient): Promise<boolean> {
    const letterIds = tx
      ? await this.repository.letterIdsByFileId(fileId, tx)
      : await this.repository.letterIdsByFileId(fileId);
    if (letterIds.length === 0) return false;
    const denied = tx
      ? await this.letters.textDeniedLetterIds(letterIds, tx)
      : await this.letters.textDeniedLetterIds(letterIds);
    return denied.size > 0;
  }

  /** Батчевая проверка приватности пачки файлов вложений бесед писем без N+1 (W11-08, #1709). */
  async textDeniedFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Set<string>> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return new Set();
    if (typeof this.repository.letterIdsByFileIds !== 'function') {
      const denied = new Set<string>();
      for (const id of unique) {
        if (await this.isTextDenied(id, tx)) denied.add(id);
      }
      return denied;
    }
    const byFile = await this.repository.letterIdsByFileIds(unique, tx);
    if (byFile.size === 0) return new Set();
    const allLetterIds = [...new Set([...byFile.values()].flat())];
    const deniedLetters = tx
      ? await this.letters.textDeniedLetterIds(allLetterIds, tx)
      : await this.letters.textDeniedLetterIds(allLetterIds);
    const result = new Set<string>();
    for (const [fileId, letterIds] of byFile) {
      if (letterIds.some((id) => deniedLetters.has(id))) result.add(fileId);
    }
    return result;
  }
}
