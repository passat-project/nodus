import type { InjectionToken } from '@nestjs/common';
import type { Readable } from 'node:stream';
import type { StorageDeleteReason } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Порт файлового хранилища (I3/I13, ADR-0013): модули-потребители (chat —
 * вложения сообщений, дальше correspondence — вложения писем) сохраняют и
 * удаляют файлы, не зная про MinIO, бакеты и ключи. Реализация — модуль files
 * (FilesStorageProvider + MinIO-драйвер), биндинг токена — там же; таблицы
 * file_* — только через репозитории модуля files.
 * Появление порта = появление первого потребителя (#57, ADR-0010).
 */
export interface FileStorageSaveInput {
  ownerId: string;
  /** Исходное имя файла (Content-Disposition при отдаче). */
  name: string;
  mime: string;
  /** Заявленный размер в байтах: провайдер сверит с фактически прожитыми. */
  size: number;
  /** Дериват: FileObject порождён из этого файла (превью #150); null —
   *  обычный пользовательский файл. Маркер пишется в file_objects.derivedFrom. */
  derivedFrom?: string;
}

export interface FileStorageContent {
  stream: Readable;
  mime: string;
  name: string;
  size: number;
}

export interface FileStorage {
  /** Стримит содержимое в объектное хранилище (без буферизации в памяти),
   *  пишет file_objects + file_versions (v1), возвращает id FileObject.
   *  При несовпадении фактического размера с заявленным объект удаляется. */
  save(input: FileStorageSaveInput, content: Readable): Promise<{ fileId: string }>;

  /** Контент файла (текущей версии) по id; null — файла нет/удалён/объект
   *  исчез (#150: воркер превью читает оригинал через порт, не зная про
   *  MinIO и ключи). Права решает модуль-потребитель ДО вызова. */
  get(fileId: string): Promise<FileStorageContent | null>;

  /** Контент готовой производной текущей версии файла (например, PDF-копии
   *  офисного документа для отправки по почте, #464); null — производной нет. */
  getDerivative?(fileId: string, kind: 'pdf'): Promise<FileStorageContent | null>;

  /** Удаляет объекты и строки файлов. Решение «можно ли удалить» (файл не
   *  привязан к сообщению) принадлежит модулю-потребителю — файлы не знают
   *  про чужие сущности. Best-effort: отсутствующий объект не ошибка. */
  remove(fileIds: string[]): Promise<void>;

  /** Переводит файлы (и их дочерние дериваты `derivedFrom`) в 30-дневную корзину
   *  (#1238): выставляет `deleted_at`/`deleted_by`/`deleted_reason`, стирает кэш
   *  текста/OCR и публикует событие `file.trashed` в outbox. Опциональный
   *  `beforeMutate` выполняется в той же транзакции ПОСЛЕ `FOR UPDATE` строк
   *  `file_objects` (не вызывается, если `lockedIds` пуст, #495 Р5); возврат
   *  массива ID сужает список переносимых в корзину файлов без отката транзакции. */
  trash?(
    fileIds: string[],
    opts: {
      deletedBy: string | null;
      reason: StorageDeleteReason;
      beforeMutate?: (tx: TransactionClient, lockedIds: string[]) => Promise<string[] | void>;
    },
  ): Promise<{ affectedCount: number; freedBytes: number; affectedIds: string[] }>;

  /** Восстанавливает файлы (и их дочерние дериваты `derivedFrom`) из 30-дневной
   *  корзины (#1238), публикует `file.restored`. `actorId` обязателен: payload
   *  события требует не-nullable актора (#1515). */
  restore?(
    fileIds: string[],
    actorId: string,
  ): Promise<{ affectedCount: number; restoredBytes: number; affectedIds: string[] }>;

  /** Физически удаляет файлы (объекты в SILO + строки в БД) из корзины или при
   *  уборке (#1238), публикует `file.purged`. */
  purgePermanently?(
    fileIds: string[],
    actorId?: string | null,
  ): Promise<{ affectedCount: number; freedBytes: number; affectedIds: string[] }>;

  /** Мягко отправляет в корзину старую аватарку (и её оригинал, если `avatarFileId`
   *  — WebP-дериват с `derivedFrom`), чтобы не оставались сироты (#1238). */
  trashAvatar?(avatarFileId: string, deletedBy: string | null): Promise<void>;

  /**
   * Создаёт независимые логические копии `FileObject` (+ `FileVersion v1`) с новыми `fileId`
   * для изоляции доменов приватности (пересылка вложений из открытых бесед в секретные,
   * ADR-0050, #2006). Для CAS-файлов переиспользует активный `FileBlob` без S3 I/O; для
   * legacy-файлов копирует содержимое в CAS. Удалённые и заражённые файлы пропускаются.
   */
  clone?(fileIds: readonly string[], ownerId: string): Promise<Map<string, string>>;
}

export const FILE_STORAGE: InjectionToken = 'FILE_STORAGE';
