import { Injectable } from '@nestjs/common';

import type { FileTextPurger } from '../../../core/ports/file-text-purger.port.js';
import { FilesRepository } from '../files.repository.js';

/**
 * Реализация порта `FILE_TEXT_PURGER` (#1250, ADR-0050):
 * сносит извлечённый текст и постраничный OCR-индекс вложений при смене режима
 * конфиденциальности или удалении родительского контекста.
 */
@Injectable()
export class FileTextPurgerProvider implements FileTextPurger {
  constructor(private readonly files: FilesRepository) {}

  purgeByFileIds(fileIds: readonly string[]): Promise<number> {
    return this.files.deleteTextExtracts(fileIds);
  }
}
