import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Read-порт метаданных файлов (ADR-0012, #55): письмо ссылается на файлы
 * plain UUID (I3), а карточке нужны имя, mime и размер для плиток и
 * просмотрщика. Подписанные ссылки письма строит `SignedUrlService` сам —
 * порт отдаёт только метаданные; содержимое отдаёт files по подписи.
 *
 * Появление порта = появление первого потребителя (ADR-0010): до писем
 * метаданные хранились денормализацией у владельца (message_attachments).
 */
export const FILE_OBJECT_READER: InjectionToken = 'FILE_OBJECT_READER';

/** Метаданные живого файла (удалённые пропускаются). */
export interface FileObjectRef {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Текущий номер версии файла (SEC-07 — закрепление `?v=` в подписанных ссылках документов). */
  version?: number;
  /** Статус антивирусной проверки файла (для фильтрации заражённых вложений в поиске, #1709). */
  scanStatus?: string;
}

/** Статус PDF-копии файла для проверки готовности перед выходом из черновика (#464). */
export type FilePdfDerivativeStatus = 'ready' | 'pending' | 'failed' | 'none';

export interface FileObjectReader {
  /** Файлы по id пачкой; отсутствующие и удалённые — пропущены.
   *  Пустой вход — без запроса к БД. Опциональный `tx` исключает голодание пула при чтении внутри транзакции. */
  refs(ids: readonly string[], tx?: TransactionClient): Promise<FileObjectRef[]>;

  /** Статус PDF-производной текущей версии файла (#464): 'none' — конвертация
   *  не требуется (не офисный файл или конвертер выключен в окружении без записи). */
  pdfStatus?(fileId: string): Promise<FilePdfDerivativeStatus>;

  /** Повторно поставить генерацию PDF в очередь (если копия ещё не готова). */
  ensurePdfQueued?(fileId: string): Promise<void>;
}
