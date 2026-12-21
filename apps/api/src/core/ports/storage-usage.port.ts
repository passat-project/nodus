import type { StorageSource } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Домены приватности файлов в админке «Хранилище» (#1709):
 * разделяют права видимости, чтобы `correspondence.view_confidential` не открывал
 * секретные проекты, конфиденциальные задачи, чужие личные отчёты и закрытые БЗ.
 */
export type StoragePrivacyDomain =
  'letter_confidential' | 'secret_project' | 'private_task' | 'personal_report' | 'restricted_kb';

/** Запись о принадлежности файла модулю-потребителю (#1238, #1709). */
export interface StorageFileUsageRecord {
  fileId: string;
  source: StorageSource;
  contextId: string | null;
  contextLabel: string | null;
  /** true для официальных зарегистрированных писем (`LetterAttachment`) —
   *  полностью запрещены к удалению из «Хранилища». */
  locked: boolean;
  /** Суммарный признак чувствительности файла (`privacyDomains.length > 0`). */
  confidential: boolean;
  /** Точный набор доменов приватности файла (#1709). */
  privacyDomains?: readonly StoragePrivacyDomain[];
  /** true, если запись существует только для сохранения приватности удалённого
   *  вложения в корзине (не считается живой привязкой при уборке, #1709). */
  deletedContextOnly?: boolean;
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
