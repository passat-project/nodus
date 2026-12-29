import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

export interface FileObjectRow {
  id: string;
  ownerId: string;
  bucket: string;
  key: string;
  /** Ссылка на физический CAS-блоб (#1504); null для legacy-файлов. */
  blobId: string | null;
  version: number;
  name: string;
  mime: string;
  size: number;
  scanStatus: string;
  /** Дериват (превью #150): id файла-оригинала; null — пользовательский файл. */
  derivedFrom: string | null;
  createdAt: Date;
}

/** Кэш текста вложения (#922): ключ — файл + версия. */
export interface FileTextExtractRow {
  fileId: string;
  version: number;
  kind: string;
  /** JSONB: [{ page, text }]. */
  pages: unknown;
  totalPages: number | null;
  chars: number;
  truncated: boolean;
  scannedPages: unknown;
  /** Статус фонового OCR (#1246): none | pending | partial | ready | failed. */
  ocrStatus?: string;
}

export interface FileVersionRow {
  id: string;
  fileObjectId: string;
  version: number;
  key: string;
  /** Ссылка на физический CAS-блоб версии (#1504); null для legacy-версий. */
  blobId: string | null;
  size: number;
  mime: string;
  sourceKey: string | null;
  sourceLastsave: bigint | null;
  createdAt: Date;
}

/**
 * Репозиторий модуля files: единственный, кто трогает таблицы file_objects/
 * file_versions (I3/I6). Чужие модули ссылаются на файлы plain UUID (правило
 * data-model: между таблицами модулей — без FK).
 */
/** TTL и потолок LRU-кэша метаданных `file_objects` (#1431): снимает `SELECT` на каждый хит аватарки/превью. */
const FILE_META_CACHE_TTL_MS = 60_000;
const FILE_META_CACHE_MAX = 2_000;

/** Входные данные для создания `FileObject` + `FileVersion` v1. */
export interface CreateFileObjectInput {
  id: string;
  ownerId: string;
  bucket: string;
  key: string;
  blobId?: string | null;
  name: string;
  mime: string;
  size: number;
  derivedFrom?: string | null;
}

@Injectable()
export class FilesRepository {
  private readonly metaCache = new Map<string, { row: FileObjectRow; expiresAt: number }>();
  /** Монотонная эпоха инвалидации — защищает `metaCache` от гонки `inFlight` findById (#1504). */
  private metaCacheEpoch = 0;

  constructor(private readonly prisma: PrismaService) {}

  /** FileObject + FileVersion v1 в одной транзакции (совместимо с внешней tx CAS #1504). */
  async createWithVersion(
    row: CreateFileObjectInput,
    tx?: TransactionClient,
  ): Promise<FileObjectRow> {
    const db = tx ?? this.prisma;
    const blobId = row.blobId ?? null;
    return db.fileObject.create({
      data: {
        id: row.id,
        ownerId: row.ownerId,
        bucket: row.bucket,
        key: row.key,
        blobId,
        version: 1,
        name: row.name,
        mime: row.mime,
        size: row.size,
        scanStatus: 'pending',
        derivedFrom: row.derivedFrom ?? null,
        versions: {
          create: { version: 1, key: row.key, blobId, size: row.size, mime: row.mime },
        },
      },
    });
  }

  /** Батчевая вставка `FileObject` + `FileVersion` v1 двумя запросами (`createMany`) внутри `tx` (#2006). */
  async createManyWithVersions(
    rows: readonly CreateFileObjectInput[],
    tx?: TransactionClient,
  ): Promise<void> {
    if (rows.length === 0) return;
    const db = tx ?? this.prisma;
    await db.fileObject.createMany({
      data: rows.map((row) => ({
        id: row.id,
        ownerId: row.ownerId,
        bucket: row.bucket,
        key: row.key,
        blobId: row.blobId ?? null,
        version: 1,
        name: row.name,
        mime: row.mime,
        size: row.size,
        scanStatus: 'pending',
        derivedFrom: row.derivedFrom ?? null,
      })),
    });
    await db.fileVersion.createMany({
      data: rows.map((row) => ({
        fileObjectId: row.id,
        version: 1,
        key: row.key,
        blobId: row.blobId ?? null,
        size: row.size,
        mime: row.mime,
      })),
    });
  }

  /** Возвращает SHA-256 контентного блоба для раннего дедупа PDF/OCR (#1504). */
  async findBlobSha256(
    blobId: string | null | undefined,
    tx?: TransactionClient,
  ): Promise<string | null> {
    if (!blobId) return null;
    const blob = await (tx ?? this.prisma).fileBlob.findUnique({
      where: { id: blobId },
      select: { sha256: true },
    });
    return blob?.sha256 ?? null;
  }

  async findById(id: string): Promise<FileObjectRow | null> {
    const cached = this.metaCache.get(id);
    if (cached) {
      if (cached.expiresAt > Date.now()) {
        this.metaCache.delete(id);
        this.metaCache.set(id, cached);
        return cached.row;
      }
      this.metaCache.delete(id);
    }
    const epoch = this.metaCacheEpoch;
    const row = await this.prisma.fileObject.findFirst({ where: { id, deletedAt: null } });
    // Кэшируем только проверенные (`clean`) или неизменяемые серверные WebP-дериваты (#1431).
    const cacheable =
      row !== null &&
      (row.scanStatus === 'clean' || (row.scanStatus !== 'infected' && row.derivedFrom !== null));
    if (cacheable && this.metaCacheEpoch === epoch) {
      if (this.metaCache.size >= FILE_META_CACHE_MAX) {
        const oldest = this.metaCache.keys().next().value;
        if (oldest !== undefined) this.metaCache.delete(oldest);
      }
      this.metaCache.set(id, { row, expiresAt: Date.now() + FILE_META_CACHE_TTL_MS });
    }
    return row;
  }

  /** Сбрасывает кэш метаданных указанных файлов (после смены версии, карантина или удаления). */
  invalidateMetaCache(ids: readonly string[]): void {
    this.metaCacheEpoch += 1;
    for (const id of ids) this.metaCache.delete(id);
  }

  /** Живые файлы по id пачкой (#55, #495): метаданные для вложений писем и задач (поддерживает `tx`). */
  findByIds(ids: readonly string[], tx?: TransactionClient): Promise<FileObjectRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return (tx ?? this.prisma).fileObject.findMany({
      where: { id: { in: [...ids] }, deletedAt: null },
    });
  }

  /** Все версии файла (новые сверху) — история просмотрщика (#138). */
  async findVersions(fileObjectId: string): Promise<FileVersionRow[]> {
    return this.prisma.fileVersion.findMany({
      where: { fileObjectId },
      orderBy: { version: 'desc' },
    });
  }

  async findVersion(fileObjectId: string, version: number): Promise<FileVersionRow | null> {
    return this.prisma.fileVersion.findUnique({
      where: { fileObjectId_version: { fileObjectId, version } },
    });
  }

  /**
   * Замок строки файла + свежее состояние для сохранения версии (AUD-015,
   * #866): `FOR UPDATE` сериализует параллельные колбэки ONLYOFFICE —
   * номер версии и дедуп считаются по заблокированной строке, а не по
   * чтению вне транзакции. Все, кто создаёт версии, обязаны брать этот замок
   * первым шагом транзакции. null — файл удалён/не найден.
   */
  async lockForSave(
    tx: TransactionClient,
    fileObjectId: string,
  ): Promise<{ file: FileObjectRow; latest: FileVersionRow | null } | null> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM file_objects
      WHERE id = ${fileObjectId}::uuid AND deleted_at IS NULL
      FOR UPDATE
    `;
    if (rows.length === 0) return null;
    const file = await tx.fileObject.findUnique({ where: { id: fileObjectId } });
    if (!file) return null;
    const latest = await tx.fileVersion.findFirst({
      where: { fileObjectId },
      orderBy: { version: 'desc' },
    });
    return { file, latest };
  }

  /**
   * Сохранение новой версии из колбэка ONLYOFFICE (#138, #1504): строка версии +
   * перевод указателя file_objects (key/blobId/size/version) одной транзакцией.
   * ВАЖНО (фикс F3): сброс `metaCache` вызывающий сервис выполняет СТРОГО ПОСЛЕ COMMIT.
   */
  async saveVersion(
    tx: TransactionClient,
    input: {
      fileObjectId: string;
      version: number;
      key: string;
      blobId?: string | null;
      size: number;
      mime: string;
      sourceKey: string;
      sourceLastsave: bigint | null;
    },
  ): Promise<FileVersionRow> {
    const blobId = input.blobId ?? null;
    const row = await tx.fileVersion.create({
      data: {
        fileObjectId: input.fileObjectId,
        version: input.version,
        key: input.key,
        blobId,
        size: input.size,
        mime: input.mime,
        sourceKey: input.sourceKey,
        sourceLastsave: input.sourceLastsave,
      },
    });
    await tx.fileObject.update({
      where: { id: input.fileObjectId },
      data: { key: input.key, blobId, size: input.size, version: input.version },
    });
    return row;
  }

  /** Кэш текста вложения (#922): текст по версии файла (с опциональным `tx`). */
  async findTextExtract(
    fileId: string,
    tx?: TransactionClient,
  ): Promise<FileTextExtractRow | null> {
    return (tx ?? this.prisma).fileTextExtract.findUnique({ where: { fileId } });
  }

  /**
   * Снять кэш текста вложений под `FOR UPDATE` на `file_objects` (#1264, #1709, ADR-0050):
   * сериализуется с `lockFile` фонового OCR и on-demand извлечения и захватывает
   * дочерние `derived_from` дериваты, исключая сохранение текста на миниатюрах.
   */
  async deleteTextExtracts(fileIds: readonly string[], tx?: TransactionClient): Promise<number> {
    if (fileIds.length === 0) return 0;
    const ids = [...new Set(fileIds)];
    const run = async (db: TransactionClient | PrismaService): Promise<number> => {
      let targetIds = ids;
      if (typeof db.$queryRaw === 'function') {
        const locked = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM file_objects
          WHERE id = ANY(${ids}::uuid[]) OR derived_from = ANY(${ids}::uuid[])
          ORDER BY id FOR UPDATE
        `);
        if (Array.isArray(locked) && locked.length > 0) {
          targetIds = [...new Set([...ids, ...locked.map((r) => r.id)])];
        }
      }
      await db.fileTextPage.deleteMany({ where: { fileId: { in: targetIds } } });
      const result = await db.fileTextExtract.deleteMany({ where: { fileId: { in: targetIds } } });
      return result.count;
    };
    if (tx) return run(tx);
    if (typeof this.prisma.$transaction === 'function') {
      return this.prisma.$transaction((innerTx) => run(innerTx));
    }
    return run(this.prisma);
  }

  /** Запись кэша текста: новая версия файла пересчитывает текст (upsert). */
  async saveTextExtract(input: {
    fileId: string;
    version: number;
    kind: string;
    pages: { page: number; text: string }[];
    totalPages: number | null;
    chars: number;
    truncated: boolean;
    scannedPages: number[];
  }): Promise<void> {
    const data = {
      version: input.version,
      kind: input.kind,
      pages: input.pages as unknown as Prisma.InputJsonValue,
      totalPages: input.totalPages,
      chars: input.chars,
      truncated: input.truncated,
      scannedPages: input.scannedPages as unknown as Prisma.InputJsonValue,
    };
    await this.prisma.fileTextExtract.upsert({
      where: { fileId: input.fileId },
      create: { fileId: input.fileId, ...data },
      update: data,
    });
  }
}
