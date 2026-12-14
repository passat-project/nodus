import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditRepository } from '../../src/core/audit/audit.repository.js';
import { TransactionRunner } from '../../src/core/database/transaction-runner.js';
import { EventBus } from '../../src/core/events/event-bus.js';
import { FILE_STORAGE } from '../../src/core/ports/file-storage.port.js';
import type { FileStorageProvider } from '../../src/modules/files/file-storage.provider.js';
import { FilesRepository } from '../../src/modules/files/files.repository.js';
import { getOfficeConfig } from '../../src/modules/files/office/office.config.js';
import { OfficeCallbackService } from '../../src/modules/files/office/office-callback.service.js';
import { OfficeTokenService } from '../../src/modules/files/office/office-token.service.js';
import {
  BLOB_KEY_PREFIX,
  STAGING_KEY_PREFIX,
} from '../../src/modules/files/storage/blob-key.util.js';
import { ContentBlobService } from '../../src/modules/files/storage/content-blob.service.js';
import { MinioStorageDriver } from '../../src/modules/files/storage/minio-storage.driver.js';
import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/**
 * Сквозные интеграционные тесты контентной дедупликации файлов в SILO (#1504, ADR-0068):
 * живые PostgreSQL (`nodus_test`) + SILO (`nodus-test-files`), HTTP-загрузки двух пользователей,
 * 65 МиБ multipart (> 64 МиБ), изоляция прав I8, корзина/purge, гонки upload/purge и ONLYOFFICE CoW.
 */

function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

async function listBlobKeysForSha(driver: MinioStorageDriver, sha: string): Promise<string[]> {
  const prefix = `${BLOB_KEY_PREFIX}${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}-`;
  const keys: string[] = [];
  for await (const obj of driver.listObjects(prefix)) {
    keys.push(obj.key);
  }
  return keys;
}

async function listStagingKeys(driver: MinioStorageDriver): Promise<string[]> {
  const keys: string[] = [];
  for await (const obj of driver.listObjects(STAGING_KEY_PREFIX)) {
    keys.push(obj.key);
  }
  return keys;
}

async function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

describe.skipIf(!process.env.DATABASE_URL || !process.env.STORAGE_ACCESS_KEY)(
  'files: контентная дедупликация CAS в SILO (integration, #1504)',
  () => {
    let fx: ChatTestFixture<'alice' | 'bob'>;
    let alice: ChatUser;
    let bob: ChatUser;
    let origin = '';
    let storage: FileStorageProvider;
    let driver: MinioStorageDriver;
    let filesRepo: FilesRepository;
    const cleanupFileIds: string[] = [];

    beforeAll(async () => {
      fx = await setupChatFixture(['alice', 'bob']);
      alice = fx.users.alice;
      bob = fx.users.bob;
      origin = fx.baseUrl.replace(/\/api\/v1$/, '');
      storage = fx.app.get<FileStorageProvider>(FILE_STORAGE);
      driver = fx.app.get(MinioStorageDriver);
      filesRepo = fx.app.get(FilesRepository);
    }, 120_000);

    afterAll(async () => {
      vi.unstubAllGlobals();
      if (fx) {
        if (cleanupFileIds.length > 0) {
          await storage.remove(cleanupFileIds).catch(() => undefined);
        }
        await fx.cleanup();
      }
    }, 60_000);

    it('дубль с другим именем и (1) у двух пользователей: 1 объект в SILO, изоляция I8, 0 утечек sha256/blobId', async () => {
      const payload = Buffer.concat([Buffer.from(`nodus-dedup-${fx.runId}-`), randomBytes(10_240)]);
      const digest = sha256Hex(payload);

      const upload = async (user: ChatUser, name: string) => {
        const form = new FormData();
        form.append('size', String(payload.length));
        form.append('file', new Blob([payload], { type: 'application/pdf' }), name);
        const res = await fetch(`${fx.baseUrl}/chat/attachments`, {
          method: 'POST',
          headers: { authorization: `Bearer ${user.token}` },
          body: form,
        });
        expect(res.status).toBe(201);
        const body = (await res.json()) as { id: string; fileId: string; url: string };
        cleanupFileIds.push(body.fileId);
        // Отсутствие sha256/blobId в ответе API (защита от оракула Р9).
        expect(JSON.stringify(body)).not.toContain(digest);
        expect('blobId' in body).toBe(false);
        return body;
      };

      const attA = await upload(alice, 'Чертёж_АС.pdf');
      const attB = await upload(bob, 'Чертёж_АС (1).pdf');

      expect(attA.fileId).not.toBe(attB.fileId);

      // Физически в SILO ровно 1 объект на хэш, а в file_blobs ровно 1 active строка.
      const blobKeys = await listBlobKeysForSha(driver, digest);
      expect(blobKeys).toHaveLength(1);
      const activeBlobs = await fx.prisma.fileBlob.findMany({
        where: { sha256: digest, state: 'active' },
      });
      expect(activeBlobs).toHaveLength(1);

      // Оба скачивают свой файл со своим именем и разными ETag (без sha256/blobId).
      const getA = await fetch(`${origin}${attA.url}`);
      const getB = await fetch(`${origin}${attB.url}`);
      expect(getA.status).toBe(200);
      expect(getB.status).toBe(200);
      expect(getA.headers.get('etag')).not.toBe(getB.headers.get('etag'));
      expect(getA.headers.get('etag')).not.toContain(digest);
      expect(getA.headers.get('etag')).not.toContain(activeBlobs[0]!.id);
      expect(decodeURIComponent(getA.headers.get('content-disposition') ?? '')).toContain(
        'Чертёж_АС.pdf',
      );
      expect(decodeURIComponent(getB.headers.get('content-disposition') ?? '')).toContain(
        'Чертёж_АС (1).pdf',
      );
      expect(Buffer.from(await getA.arrayBuffer()).equals(payload)).toBe(true);
      expect(Buffer.from(await getB.arrayBuffer()).equals(payload)).toBe(true);

      // I8: Боб не имеет доступа ни к метаданным/версиям файла Алисы (404), ни к контенту без подписи (400/401).
      const forbiddenVersions = await fetch(`${fx.baseUrl}/files/${attA.fileId}/versions`, {
        headers: { authorization: `Bearer ${bob.token}` },
      });
      expect([403, 404]).toContain(forbiddenVersions.status);
      const unsignedContent = await fetch(`${fx.baseUrl}/files/${attA.fileId}/content`, {
        headers: { authorization: `Bearer ${bob.token}` },
      });
      expect([400, 401, 403, 404]).toContain(unsignedContent.status);

      // Независимое удаление: trash + purge копии Алисы не ломает Боба (freedBytes === 0).
      await storage.trash([attA.fileId], { deletedBy: alice.id, reason: 'admin_cleanup' });
      const purgeA = await storage.purgePermanently([attA.fileId], alice.id, { onlyTrashed: true });
      expect(purgeA.affectedCount).toBe(1);
      expect(purgeA.freedBytes).toBe(0);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(1);

      // Копия Боба продолжает читаться 200 байт-в-байт.
      const getBAfter = await fetch(`${origin}${attB.url}`);
      expect(getBAfter.status).toBe(200);
      expect(Buffer.from(await getBAfter.arrayBuffer()).equals(payload)).toBe(true);

      // Удаление последней копии Боба освобождает физический объект и возвращает реальный размер.
      await storage.trash([attB.fileId], { deletedBy: bob.id, reason: 'admin_cleanup' });
      const purgeB = await storage.purgePermanently([attB.fileId], bob.id, { onlyTrashed: true });
      expect(purgeB.affectedCount).toBe(1);
      expect(purgeB.freedBytes).toBe(payload.length);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(0);
      expect(await fx.prisma.fileBlob.count({ where: { sha256: digest } })).toBe(0);

      // Защита официального письма (locked): если та же копия загружена в письмо и в чат,
      // удаление копии в чате не трогает письмо и его физический блоб в SILO.
      const letterFile = await storage.save(
        {
          ownerId: alice.id,
          name: 'Официальное_письмо.pdf',
          mime: 'application/pdf',
          size: payload.length,
        },
        Readable.from([payload]),
      );
      const chatCopy = await storage.save(
        {
          ownerId: bob.id,
          name: 'Официальное_письмо (1).pdf',
          mime: 'application/pdf',
          size: payload.length,
        },
        Readable.from([payload]),
      );
      cleanupFileIds.push(letterFile.fileId, chatCopy.fileId);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(1);
      await storage.remove([chatCopy.fileId]);
      const letterRead = await storage.get(letterFile.fileId);
      expect(letterRead).not.toBeNull();
      expect((await readStreamToBuffer(letterRead!.stream)).equals(payload)).toBe(true);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(1);
      await storage.remove([letterFile.fileId]);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(0);
    }, 60_000);

    it('крупный файл 65 МиБ (multipart > 64 МиБ): staging → CopyObject → 1 блоб в SILO и 0 хвостов staging', async () => {
      const size = 65 * 1024 * 1024;
      const chunk = Buffer.alloc(1024 * 1024);
      // Уникальный паттерн этого запуска в начале первого мегабайта.
      Buffer.from(`nodus-65m-${fx.runId}-`).copy(chunk);
      const hash = createHash('sha256');
      for (let i = 0; i < 65; i++) hash.update(chunk);
      const digest = hash.digest('hex');

      const makeStream = () =>
        Readable.from(
          (function* () {
            for (let i = 0; i < 65; i++) yield chunk;
          })(),
        );

      const first = await storage.save(
        { ownerId: alice.id, name: 'render-65mb.mp4', mime: 'video/mp4', size },
        makeStream(),
      );
      cleanupFileIds.push(first.fileId);

      const second = await storage.save(
        { ownerId: bob.id, name: 'render-65mb (1).mp4', mime: 'video/mp4', size },
        makeStream(),
      );
      cleanupFileIds.push(second.fileId);

      expect(first.fileId).not.toBe(second.fileId);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(1);
      expect(await listStagingKeys(driver)).toHaveLength(0);

      // Освобождаем 65 МиБ сразу после проверки.
      await storage.remove([first.fileId, second.fileId]);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(0);
    }, 120_000);

    it('5 параллельных загрузок одного хэша и гонка purge + save не оставляют дублей и битых 404-ссылок', async () => {
      const payload = Buffer.concat([Buffer.from(`race-5x-${fx.runId}-`), randomBytes(4096)]);
      const digest = sha256Hex(payload);

      const results = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          storage.save(
            {
              ownerId: idx % 2 === 0 ? alice.id : bob.id,
              name: `parallel-${idx}.bin`,
              mime: 'application/octet-stream',
              size: payload.length,
            },
            Readable.from([payload]),
          ),
        ),
      );
      const ids = results.map((r) => r.fileId);
      cleanupFileIds.push(...ids);

      expect(new Set(ids).size).toBe(5);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(1);
      expect(await fx.prisma.fileBlob.count({ where: { sha256: digest, state: 'active' } })).toBe(
        1,
      );

      // Удаляем 4 из 5, затем одновременно удаляем 5-й и загружаем 6-й (гонка purge vs save).
      await storage.remove(ids.slice(0, 4));
      const [, sixth] = await Promise.all([
        storage.remove([ids[4]!]),
        storage.save(
          {
            ownerId: bob.id,
            name: 'after-race.bin',
            mime: 'application/octet-stream',
            size: payload.length,
          },
          Readable.from([payload]),
        ),
      ]);
      cleanupFileIds.push(sixth.fileId);

      const content = await storage.get(sixth.fileId);
      expect(content).not.toBeNull();
      const got = await readStreamToBuffer(content!.stream);
      expect(got.equals(payload)).toBe(true);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(1);

      await storage.remove([sixth.fileId]);
      expect(await listBlobKeysForSha(driver, digest)).toHaveLength(0);
    }, 60_000);

    it('Copy-on-Write ONLYOFFICE и смешанный режим legacy + CAS работают без порчи общих блобов', async () => {
      const v1Bytes = Buffer.from(`office-v1-${fx.runId}`);
      const v2Bytes = Buffer.from(`office-v2-edited-${fx.runId}`);
      const v1Sha = sha256Hex(v1Bytes);
      const v2Sha = sha256Hex(v2Bytes);

      const fileA = await storage.save(
        {
          ownerId: alice.id,
          name: 'Договор.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: v1Bytes.length,
        },
        Readable.from([v1Bytes]),
      );
      const fileB = await storage.save(
        {
          ownerId: bob.id,
          name: 'Договор_копия.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: v1Bytes.length,
        },
        Readable.from([v1Bytes]),
      );
      cleanupFileIds.push(fileA.fileId, fileB.fileId);

      // Редактируем документ Алисы в ONLYOFFICE (v1 → v2).
      const officeConfig = getOfficeConfig();
      const callbackService = new OfficeCallbackService(
        filesRepo,
        fx.app.get(ContentBlobService),
        fx.app.get(TransactionRunner),
        fx.app.get(EventBus),
        fx.app.get(AuditRepository),
        new OfficeTokenService(officeConfig),
        { enqueuePdf: async () => undefined } as never,
        officeConfig,
        { filterActiveUserIds: async (ids: string[]) => ids } as never,
        { editorsOf: async () => [] } as never,
        { setContext: () => undefined, info: () => undefined, warn: () => undefined } as never,
      );
      const origFetch = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const urlStr =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (urlStr.includes('/mock-ds-v2')) {
            return new Response(v2Bytes, {
              status: 200,
              headers: { 'content-length': String(v2Bytes.length) },
            });
          }
          return origFetch(input, init);
        }),
      );
      try {
        await callbackService.handle(fileA.fileId, {
          status: 2,
          key: `${fileA.fileId}.v1`,
          url: `${officeConfig.internalUrl}/mock-ds-v2`,
          lastsave: new Date().toISOString(),
        });
      } finally {
        vi.unstubAllGlobals();
      }

      // У Алисы — v2, у Боба — исходная v1; в SILO по одному блобу на v1 и v2.
      const gotA = await storage.get(fileA.fileId);
      const gotB = await storage.get(fileB.fileId);
      expect((await readStreamToBuffer(gotA!.stream)).equals(v2Bytes)).toBe(true);
      expect((await readStreamToBuffer(gotB!.stream)).equals(v1Bytes)).toBe(true);
      expect(await listBlobKeysForSha(driver, v1Sha)).toHaveLength(1);
      expect(await listBlobKeysForSha(driver, v2Sha)).toHaveLength(1);

      // Смешанный режим: legacy-файл (`blob_id IS NULL`) читается и удаляется штатно.
      const legacyId = randomUUID();
      const legacyKey = `files/${legacyId}`;
      const legacyBytes = Buffer.from(`legacy-${fx.runId}`);
      await driver.put(legacyKey, legacyBytes.length, 'text/plain', Readable.from([legacyBytes]));
      await filesRepo.createWithVersion({
        id: legacyId,
        ownerId: alice.id,
        bucket: (await filesRepo.findById(fileA.fileId))!.bucket,
        key: legacyKey,
        blobId: null,
        name: 'legacy.txt',
        mime: 'text/plain',
        size: legacyBytes.length,
      });
      cleanupFileIds.push(legacyId);

      const gotLegacy = await storage.get(legacyId);
      expect((await readStreamToBuffer(gotLegacy!.stream)).equals(legacyBytes)).toBe(true);
      await storage.remove([legacyId]);
      expect(await storage.get(legacyId)).toBeNull();

      await storage.remove([fileA.fileId, fileB.fileId]);
      expect(await listBlobKeysForSha(driver, v1Sha)).toHaveLength(0);
      expect(await listBlobKeysForSha(driver, v2Sha)).toHaveLength(0);
    }, 60_000);
  },
);
