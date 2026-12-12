import type { StorageSource } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/** Запись о принадлежности файла модулю-потребителю (#1238). */
export interface StorageFileUsageRecord {
  fileId: string;
  source: StorageSource;
  contextId: string | null;
  contextLabel: string | null;
  /** true для официальных зарегистрированных писем (`LetterAttachment`) —
   *  полностью запрещены к удалению из «Хранилища». */
  locked: boolean;
  /** true для конфиденциальных сущностей — скрыты без `correspondence.view_confidential`. */
  confidential: boolean;
}

/** Группа кандидатов безопасной уборки от модуля-контрибьютора. */
export interface StorageCleanupCandidateBucket {
  kind: 'unclaimed-and-exports' | 'stale-avatars-and-previews';
  fileIds: string[];
  /** Дополнительные байты/количество, если модуль сам считает вес (опционально). */
  countOverride?: number;
}

/**
 * Контрибьютор принадлежности и безопасной уборки файлов (#1238, I3/I6).
 * Каждый модуль-владелец (`chat`, `correspondence`, `kb`, `directory`, `views`)
 * объявляет статический маркер `static readonly storageUsageSource` и регистрирует
 * провайдер у себя; `StorageUsageRegistry` находит их через `DiscoveryService`,
 * сохраняя отсутствие межмодульных импортов.
 */
export interface StorageUsageContributor {
  readonly storageUsageSource: string;

  /** Must-be-fresh проверка конкретного набора `fileIds` (перед удалением/корзиной
   *  и при точечном обновлении `file_usage_index`). */
  inspectFileIds(
    fileIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<Map<string, StorageFileUsageRecord>>;

  /** Полный сбор ссылок модуля для переиндексации `file_usage_index`. */
  collectAll(): Promise<StorageFileUsageRecord[]>;

  /** Кандидаты на безопасную уборку (брошенные загрузки, протухшие выгрузки,
   *  старые аватары/превью ссылок). */
  collectCleanupCandidates?(): Promise<StorageCleanupCandidateBucket[]>;

  /** Выполнить безопасную уборку записей модуля (возвращает `fileIds` для
   *  физического удаления или отправки в корзину). */
  runCleanup?(
    kind: 'unclaimed-and-exports' | 'stale-avatars-and-previews',
  ): Promise<{ fileIds: string[] }>;
}
