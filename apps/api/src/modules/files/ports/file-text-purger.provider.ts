import { Injectable, Optional } from '@nestjs/common';
import { FILE_EVENTS } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import type { FileTextPurger } from '../../../core/ports/file-text-purger.port.js';
import { FilesRepository } from '../files.repository.js';

/**
 * Реализация порта `FILE_TEXT_PURGER` (#1250, #1264, ADR-0050):
 * атомарно сносит извлечённый текст и постраничный OCR-индекс вложений под `FOR UPDATE`
 * и публикует `file.text_purged` в outbox для синхронной очистки `search_chunks` и
 * переиндексации всех связанных сущностей (включая ранее пересланные копии сообщений).
 */
@Injectable()
export class FileTextPurgerProvider implements FileTextPurger {
  constructor(
    private readonly files: FilesRepository,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly eventBus?: EventBus,
  ) {}

  async purgeByFileIds(fileIds: readonly string[]): Promise<number> {
    const unique = [...new Set(fileIds)];
    if (unique.length === 0) return 0;
    if (this.txRunner && this.eventBus) {
      return this.txRunner.run(async (tx) => {
        const count = await this.files.deleteTextExtracts(unique, tx);
        await this.eventBus!.emit(tx, FILE_EVENTS.TEXT_PURGED, { fileIds: unique });
        return count;
      });
    }
    return this.files.deleteTextExtracts(unique);
  }
}
