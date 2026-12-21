import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';

import { AuditRepository } from '../../src/core/audit/audit.repository.js';
import { TransactionRunner } from '../../src/core/database/transaction-runner.js';
import { EventBus } from '../../src/core/events/event-bus.js';
import { FilesRepository } from '../../src/modules/files/files.repository.js';
import {
  getOfficeConfig,
  type OfficeConfig,
} from '../../src/modules/files/office/office.config.js';
import { OfficeCallbackService } from '../../src/modules/files/office/office-callback.service.js';
import { OfficeTokenService } from '../../src/modules/files/office/office-token.service.js';
import {
  BLOB_KEY_PREFIX,
  STAGING_KEY_PREFIX,
} from '../../src/modules/files/storage/blob-key.util.js';
import { ContentBlobService } from '../../src/modules/files/storage/content-blob.service.js';
import type { MinioStorageDriver } from '../../src/modules/files/storage/minio-storage.driver.js';

/** Вычисляет SHA-256 буфера в hex для проверок CAS-дедупликации. */
export function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** Возвращает все физические ключи блобов заданного SHA-256 в бакете SILO. */
export async function listBlobKeysForSha(
  driver: MinioStorageDriver,
  sha: string,
): Promise<string[]> {
  const prefix = `${BLOB_KEY_PREFIX}${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}-`;
  const keys: string[] = [];
  for await (const obj of driver.listObjects(prefix)) {
    keys.push(obj.key);
  }
  return keys;
}

/** Возвращает все невычищенные временные staging-ключи в бакете SILO. */
export async function listStagingKeys(driver: MinioStorageDriver): Promise<string[]> {
  const keys: string[] = [];
  for await (const obj of driver.listObjects(STAGING_KEY_PREFIX)) {
    keys.push(obj.key);
  }
  return keys;
}

/** Читает поток целиком в буфер для байтового сравнения в интеграционных тестах. */
export async function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

/** Собирает `OfficeCallbackService` с живыми CAS/БД-зависимостями и заглушкой очереди PDF. */
export function buildTestOfficeCallbackService(
  app: INestApplication,
  filesRepo: FilesRepository,
): { callbackService: OfficeCallbackService; officeConfig: OfficeConfig } {
  // Явно включаем office/edit для теста независимо от env CI (#1709).
  const officeConfig: OfficeConfig = { ...getOfficeConfig(), enabled: true, editEnabled: true };
  const callbackService = new OfficeCallbackService(
    filesRepo,
    app.get(ContentBlobService),
    app.get(TransactionRunner),
    app.get(EventBus),
    app.get(AuditRepository),
    new OfficeTokenService(officeConfig),
    { enqueuePdf: async () => undefined } as never,
    officeConfig,
    { filterActiveUserIds: async (ids: string[]) => ids } as never,
    {
      editorsOf: async () => [],
      getActiveEditKey: async () => null,
      clearActiveEditKey: async () => undefined,
    } as never,
    { setContext: () => undefined, info: () => undefined, warn: () => undefined } as never,
    { contributors: () => [] } as never,
  );
  return { callbackService, officeConfig };
}
