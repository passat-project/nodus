import { Inject, Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  FileObjectReader,
  FileObjectRef,
  FilePdfDerivativeStatus,
} from '../../../core/ports/file-object-reader.port.js';
import { DERIVATIVES_CONFIG, type DerivativesConfig } from '../derivatives/derivatives.config.js';
import { DerivativesQueue } from '../derivatives/derivatives.queue.js';
import { DerivativesRepository } from '../derivatives/derivatives.repository.js';
import { DerivativesService } from '../derivatives/derivatives.service.js';
import { FilesRepository } from '../files.repository.js';

/**
 * Реализация порта метаданных файлов (#55, #464): наружу — только интерфейс,
 * `file_objects` и `file_derivatives` читают репозитории модуля files (I3/I6).
 */
@Injectable()
export class FileObjectReaderProvider implements FileObjectReader {
  constructor(
    private readonly files: FilesRepository,
    private readonly derivatives: DerivativesRepository,
    private readonly derivativesService: DerivativesService,
    private readonly derivativesQueue: DerivativesQueue,
    @Inject(DERIVATIVES_CONFIG) private readonly derivativesConfig: DerivativesConfig,
  ) {}

  async refs(ids: readonly string[], tx?: TransactionClient): Promise<FileObjectRef[]> {
    if (ids.length === 0) return [];
    const rows = await this.files.findByIds(ids, tx);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      mime: row.mime,
      size: row.size,
      version: row.version,
      scanStatus: row.scanStatus,
    }));
  }

  /** Проверка готовности PDF-копии офисного документа текущей версии (#464). */
  async pdfStatus(fileId: string): Promise<FilePdfDerivativeStatus> {
    const file = await this.files.findById(fileId);
    if (!file || !this.derivativesService.shouldGeneratePdf(file.name)) return 'none';
    const row = await this.derivatives.find(fileId, file.version, 'pdf');
    if (row?.status === 'ready') return 'ready';
    if (row?.status === 'failed') return 'failed';
    if (row?.status === 'pending') return 'pending';
    // Если Gotenberg выключен в окружении и строки производной нет — конвертация не активна.
    if (!this.derivativesConfig.gotenbergUrl) return 'none';
    return 'pending';
  }

  /** Постановка генерации PDF в очередь при неготовой копии (#464). */
  async ensurePdfQueued(fileId: string): Promise<void> {
    if (!this.derivativesConfig.gotenbergUrl) return;
    const file = await this.files.findById(fileId);
    if (!file || !this.derivativesService.shouldGeneratePdf(file.name)) return;
    await this.derivativesQueue.enqueuePdf(fileId, file.version);
  }
}
