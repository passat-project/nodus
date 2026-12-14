import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import * as Minio from 'minio';
import type { Readable } from 'node:stream';

import { FILES_CONFIG, type FilesConfig } from '../files.config.js';
import type { ByteRange } from '../content-range.js';
import {
  assertRemoveObjectsSucceeded,
  putCheckedStream,
  SILO_MULTIPART_PART_SIZE,
  sizeMismatchError,
} from './minio-storage-stream.util.js';

/** Результат потоковой записи объекта в SILO. */
export interface PutResult {
  etag: string | null;
  /** Фактически прочитанные байты (сверка с заявленным size). */
  bytes: number;
}

/** Результат потоковой записи объекта в SILO с одновременным SHA-256 (#1504). */
export interface PutWithHashResult extends PutResult {
  /** SHA-256 содержимого в нижнем регистре (64 hex-символа). */
  sha256: string;
}

/** Незавершённая multipart-загрузка бакета (#715). */
export interface IncompleteUploadInfo {
  key: string;
  uploadId: string;
  /** Момент инициации (S3 `Initiated`); null — хранилище дату не сообщило:
   *  возраст неизвестен, такую загрузку уборка не трогает (fail-safe). */
  initiatedAt: Date | null;
  /** Уже залитые части — для метрики уборки (байт). */
  bytes: number;
}

/** Метаданные физического объекта в бакете SILO для сверки сирот (#1238). */
export interface BucketObjectInfo {
  key: string;
  size: number;
  lastModified: Date | null;
}

/**
 * Драйвер MinIO (S3 API) — реализация транспортной части хранилища ADR-0013.
 * Живёт внутри модуля files: бакеты/ключи наружу не выходят (наружу — порт
 * FILE_STORAGE). Стрим без буферизации: putObject требует заявленный size,
 * фактический подсчёт — обёрткой-счётчиком (обрыв/подмена = мусор не храним).
 */
@Injectable()
export class MinioStorageDriver implements OnModuleInit {
  private readonly client: Minio.Client;

  constructor(@Inject(FILES_CONFIG) private readonly config: FilesConfig) {
    this.client = new Minio.Client({
      endPoint: config.endpoint,
      port: config.port,
      useSSL: config.useSSL,
      accessKey: config.accessKey,
      secretKey: config.secretKey,
      partSize: SILO_MULTIPART_PART_SIZE,
    });
  }

  /** Бакет создаётся лениво на старте (compose-контур делает это minio-init,
   *  host-dev/CI — здесь; идемпотентно). Fail-fast: недоступный MinIO —
   *  понятная ошибка старта, а не 500-е на каждом вложении. */
  async onModuleInit(): Promise<void> {
    const { bucket } = this.config;
    if (!(await this.client.bucketExists(bucket))) {
      await this.client.makeBucket(bucket);
    }
  }

  /** Записывает поток или готовый буфер в бакет SILO с контролем заявленного размера. */
  async put(
    key: string,
    size: number,
    mime: string,
    content: Readable | Buffer,
  ): Promise<PutResult> {
    if (Buffer.isBuffer(content)) {
      if (content.length !== size) throw sizeMismatchError(size, content.length);
      const info = await this.client.putObject(this.config.bucket, key, content, size, {
        'Content-Type': mime,
      });
      return { etag: info.etag ?? null, bytes: content.length };
    }
    const { etag, bytes } = await this.putInternal(key, size, mime, content, false);
    return { etag, bytes };
  }

  /**
   * Записывает поток в бакет SILO без буферизации в RAM, одновременно вычисляя
   * целофайловый SHA-256 в одном `Transform`-проходе (#1504, ADR-0068).
   */
  async putWithHash(
    key: string,
    size: number,
    mime: string,
    content: Readable,
  ): Promise<PutWithHashResult> {
    const { etag, bytes, sha256 } = await this.putInternal(key, size, mime, content, true);
    return { etag, bytes, sha256: sha256! };
  }

  /**
   * Выполняет серверное копирование объекта внутри того же бакета SILO (S3 `CopyObject`)
   * без перегона байтов через Node.js (#1504). Сырой путь без ручного `encodeURIComponent`:
   * `minio@8` сам экранирует `sourceBucketNameAndObjectName` через `uriResourceEscape`.
   */
  async copy(sourceKey: string, targetKey: string): Promise<{ etag: string | null }> {
    const info = await this.client.copyObject(
      this.config.bucket,
      targetKey,
      `/${this.config.bucket}/${sourceKey}`,
    );
    const etag = 'etag' in info ? (info.etag ?? null) : (info.Etag ?? null);
    return { etag };
  }

  /**
   * Внутренняя реализация `put`/`putWithHash`: контролирует размер, считает SHA-256,
   * защищает от `uncaughtException`/зависания стрима и отделяет `FILE_SIZE_MISMATCH` от S3-сбоев.
   */
  private putInternal(
    key: string,
    size: number,
    mime: string,
    content: Readable,
    computeHash: boolean,
  ): Promise<PutResult & { sha256?: string }> {
    return putCheckedStream({
      client: this.client,
      bucket: this.config.bucket,
      key,
      size,
      mime,
      content,
      computeHash,
      onCleanupError: async (failedKey) => {
        await this.abortIncomplete(failedKey);
        await this.remove([failedKey]).catch(() => undefined);
      },
    });
  }

  /**
   * Отменить незавершённую multipart-загрузку ключа (best effort). Части,
   * брошенные при обрыве соединения/сбое, иначе не убирает никто: ключ —
   * свежий UUID, объект ещё не создан, а DeleteObject загрузку не отменяет.
   * Требует ListBucketMultipartUploads (искать) + AbortMultipartUpload.
   */
  private async abortIncomplete(key: string): Promise<void> {
    try {
      await this.client.removeIncompleteUpload(this.config.bucket, key);
    } catch {
      // Сбой уборки не должен подменять исходную ошибку загрузки.
    }
  }

  /**
   * Перечислить незавершённые multipart-загрузки бакета (#715): брошенные
   * жёстким падением процесса (kill/OOM/перезапуск api) не убирает никто —
   * ключ свежий UUID, «продолжение» по нему невозможно, DeleteObject загрузку
   * не отменяет, ILM-правила на незавершённые загрузки в SILO нет.
   * SDK отдаёт байты частей (listParts на каждую загрузку), дату инициации —
   * в поле `initiated` ответа ListMultipartUploads (в типе пакета не объявлена).
   */
  async listIncompleteUploads(): Promise<IncompleteUploadInfo[]> {
    const uploads: IncompleteUploadInfo[] = [];
    const stream = this.client.listIncompleteUploads(this.config.bucket, '', true);
    for await (const item of stream) {
      const raw = item as { key?: string; uploadId?: string; size?: number; initiated?: Date };
      // Нерекурсивный листинг отдаёт ещё и префиксы — нам нужны только загрузки.
      if (!raw.key || !raw.uploadId) continue;
      const initiated = raw.initiated instanceof Date ? raw.initiated : null;
      uploads.push({
        key: raw.key,
        uploadId: raw.uploadId,
        initiatedAt: initiated && !Number.isNaN(initiated.getTime()) ? initiated : null,
        bytes: raw.size ?? 0,
      });
    }
    return uploads;
  }

  /** Отменить конкретную незавершённую загрузку по uploadId (#715): точнее
   *  поиска по ключу (не задевает новую загрузку того же ключа). */
  async abortIncompleteUpload(key: string, uploadId: string): Promise<void> {
    await this.client.abortMultipartUpload(this.config.bucket, key, uploadId);
  }

  /**
   * Поток объекта. `range` — чтение только запрошенного среза (#1005,
   * перемотка видео): S3-запрос с `Range`, без буферизации; без диапазона —
   * весь объект. Конец диапазона включительно, как в HTTP.
   */
  async get(key: string, range?: ByteRange): Promise<Readable> {
    if (!range) return this.client.getObject(this.config.bucket, key);
    return this.client.getPartialObject(
      this.config.bucket,
      key,
      range.start,
      range.end - range.start + 1,
    );
  }

  /** Удаляет объекты из SILO и проверяет массив частичных ошибок S3 `DeleteObjects`. */
  async remove(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const results = await this.client.removeObjects(this.config.bucket, keys);
    assertRemoveObjectsSucceeded(results);
  }

  /**
   * Потоковое перечисление физических объектов бакета SILO (#1238) для сверки
   * сирот (объектов на диске, которых нет в `file_objects`/`file_versions`/
   * `file_derivatives`). Читает через `listObjectsV2` без буферизации тела.
   */
  async *listObjects(prefix = ''): AsyncGenerator<BucketObjectInfo> {
    const stream = this.client.listObjectsV2(this.config.bucket, prefix, true);
    for await (const item of stream) {
      const raw = item as { name?: string; size?: number; lastModified?: Date };
      if (!raw.name) continue;
      const lm = raw.lastModified instanceof Date ? raw.lastModified : null;
      yield {
        key: raw.name,
        size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? raw.size : 0,
        lastModified: lm && !Number.isNaN(lm.getTime()) ? lm : null,
      };
    }
  }
}
