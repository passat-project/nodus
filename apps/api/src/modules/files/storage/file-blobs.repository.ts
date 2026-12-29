import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Запись физического контентного блоба (`file_blobs`, ADR-0068, #1504). */
export interface FileBlobRow {
  id: string;
  bucket: string;
  sha256: string;
  storageKey: string;
  size: number;
  state: 'active' | 'deleting';
}

/** Ссылка на блоб, переведённый в `state = 'deleting'` для пост-коммитной уборки SILO. */
export interface DeletingBlobRef {
  id: string;
  storageKey: string;
  size: number;
}

/** Результат привязки активного блоба внутри транзакции. */
export interface EnsureActiveBlobResult {
  blob: FileBlobRow;
  /** true, если выиграл и был вставлен переданный `candidate`; false — переиспользован существующий. */
  usedCandidate: boolean;
}

/**
 * Внутренний сигнал гонки: fast-path опирался на существующий `active`-блоб без
 * загрузки кандидата в SILO, но конкурентный `purge` успел перевести его в `deleting`
 * до входа в транзакцию. Вызывающий повторяет попытку с загрузкой кандидата.
 */
export class BlobVanishedRetryError extends Error {
  constructor(sha256: string) {
    super(`Active blob vanished before transaction lock (sha256=${sha256.slice(0, 12)})`);
    this.name = 'BlobVanishedRetryError';
  }
}

/** Сырая строка из SQL-запросов по таблице `file_blobs`. */
interface RawBlobRow {
  id: string;
  bucket: string;
  sha256: string;
  storage_key: string;
  size: bigint | number;
  state: string;
}

/** Преобразует сырую строку PostgreSQL в типизированную `FileBlobRow`. */
function mapBlobRow(raw: RawBlobRow): FileBlobRow {
  return {
    id: raw.id,
    bucket: raw.bucket,
    sha256: raw.sha256,
    storageKey: raw.storage_key,
    size: Number(raw.size),
    state: raw.state === 'deleting' ? 'deleting' : 'active',
  };
}

/** Максимальное число внутренних повторов при мгновенном удалении победителя гонки. */
const MAX_INSERT_RETRIES = 3;

/**
 * Репозиторий физических контентных блобов (`file_blobs`, ADR-0068, #1504).
 *
 * Инварианты конкурентности:
 * - Частичный unique `(bucket, sha256) WHERE state = 'active'` гарантирует ровно один
 *   живой блоб на уникальное содержимое в бакете.
 * - Захват `file_blobs` всегда выполняется строго ПОСЛЕ блокировок `file_objects`
 *   и в детерминированном порядке `ORDER BY id FOR UPDATE`.
 */
@Injectable()
export class FileBlobsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Поиск активного блоба без блокировки (быстрый предварительный check вне транзакции). */
  async findActiveBySha256(bucket: string, sha256: string): Promise<FileBlobRow | null> {
    const rows = await this.prisma.$queryRaw<RawBlobRow[]>(Prisma.sql`
      SELECT id, bucket, sha256, storage_key, size, state
      FROM file_blobs
      WHERE bucket = ${bucket}
        AND sha256 = ${sha256}
        AND state = 'active'
      LIMIT 1
    `);
    return rows[0] ? mapBlobRow(rows[0]) : null;
  }

  /** Возвращает SHA-256 блоба по id (для раннего OCR/PDF дедупа). */
  async findSha256ById(blobId: string, tx?: TransactionClient): Promise<string | null> {
    const db = tx ?? this.prisma;
    const row = await db.fileBlob.findUnique({
      where: { id: blobId },
      select: { sha256: true },
    });
    return row?.sha256 ?? null;
  }

  /** Блокирует активный блоб по `(bucket, sha256)` внутри транзакции (`FOR UPDATE`). */
  async lockActiveBySha256InTx(
    tx: TransactionClient,
    bucket: string,
    sha256: string,
  ): Promise<FileBlobRow | null> {
    const rows = await tx.$queryRaw<RawBlobRow[]>(Prisma.sql`
      SELECT id, bucket, sha256, storage_key, size, state
      FROM file_blobs
      WHERE bucket = ${bucket}
        AND sha256 = ${sha256}
        AND state = 'active'
      ORDER BY id
      FOR UPDATE
    `);
    return rows[0] ? mapBlobRow(rows[0]) : null;
  }

  /**
   * Блокирует набор активных блобов по `id` в детерминированном порядке `ORDER BY id ASC FOR UPDATE`
   * внутри транзакции (исключает AB-BA deadlock при батчевом CAS-клонировании, #2006).
   */
  async lockActiveByIdsInTx(
    tx: TransactionClient,
    blobIds: readonly string[],
  ): Promise<Map<string, FileBlobRow>> {
    const unique = [...new Set(blobIds)].sort();
    if (unique.length === 0) return new Map();
    const rows = await tx.$queryRaw<RawBlobRow[]>(Prisma.sql`
      SELECT id, bucket, sha256, storage_key, size, state
      FROM file_blobs
      WHERE id = ANY(${unique}::uuid[])
        AND state = 'active'
      ORDER BY id ASC
      FOR UPDATE
    `);
    return new Map(rows.map((row) => [row.id, mapBlobRow(row)]));
  }

  /** Блокирует конкретный активный блоб по `id` внутри транзакции (`state = 'active' FOR UPDATE`). */
  async lockActiveByIdInTx(tx: TransactionClient, blobId: string): Promise<FileBlobRow | null> {
    const locked = await this.lockActiveByIdsInTx(tx, [blobId]);
    return locked.get(blobId) ?? null;
  }

  /**
   * Гарантирует наличие заблокированного `active`-блоба внутри транзакции:
   * - если `candidate === null` (fast-path): лочит существующий `active`-блоб,
   *   а при его исчезновении бросает `BlobVanishedRetryError`;
   * - если `candidate !== null`: идемпотентно вставляет кандидата через
   *   `ON CONFLICT (bucket, sha256) WHERE state = 'active' DO NOTHING`,
   *   а при проигрыше гонки лочит и возвращает победителя.
   */
  async ensureActiveInTx(
    tx: TransactionClient,
    input: {
      bucket: string;
      sha256: string;
      size: number;
      candidate: { id: string; storageKey: string } | null;
    },
  ): Promise<EnsureActiveBlobResult> {
    if (!input.candidate) {
      const existing = await this.lockActiveBySha256InTx(tx, input.bucket, input.sha256);
      if (!existing) throw new BlobVanishedRetryError(input.sha256);
      return { blob: existing, usedCandidate: false };
    }

    const sizeBigInt = BigInt(input.size);
    for (let attempt = 0; attempt < MAX_INSERT_RETRIES; attempt++) {
      const inserted = await tx.$queryRaw<RawBlobRow[]>(Prisma.sql`
        INSERT INTO file_blobs (id, bucket, sha256, storage_key, size, state, created_at, updated_at)
        VALUES (
          ${input.candidate.id}::uuid,
          ${input.bucket},
          ${input.sha256},
          ${input.candidate.storageKey},
          ${sizeBigInt},
          'active',
          NOW(),
          NOW()
        )
        ON CONFLICT (bucket, sha256) WHERE state = 'active' DO NOTHING
        RETURNING id, bucket, sha256, storage_key, size, state
      `);
      if (inserted[0]) {
        return { blob: mapBlobRow(inserted[0]), usedCandidate: true };
      }

      const winner = await this.lockActiveBySha256InTx(tx, input.bucket, input.sha256);
      if (winner) {
        return { blob: winner, usedCandidate: false };
      }
    }

    throw new BlobVanishedRetryError(input.sha256);
  }

  /**
   * Переводит осиротевшие блобы из списка кандидатов в `state = 'deleting'` внутри
   * транзакции удаления строк. Вызывается строго ПОСЛЕ удаления ссылок из
   * `file_objects` / `file_versions` / `file_derivatives`.
   */
  async markOrphanedBlobsDeletingInTx(
    tx: TransactionClient,
    candidateBlobIds: Iterable<string>,
  ): Promise<DeletingBlobRef[]> {
    const uniqueIds = [...new Set(candidateBlobIds)].filter(Boolean).sort();
    if (uniqueIds.length === 0) return [];

    // Блокируем кандидатов в детерминированном порядке `ORDER BY id` (защита от deadlock).
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id
      FROM file_blobs
      WHERE id = ANY(${uniqueIds}::uuid[])
        AND state = 'active'
      ORDER BY id
      FOR UPDATE
    `);
    const lockedIds = locked.map((row) => row.id);
    if (lockedIds.length === 0) return [];

    // Переводим в `deleting` только те блобы, на которые не осталось ни одной ссылки в 3 таблицах.
    const marked = await tx.$queryRaw<Array<{ id: string; storage_key: string; size: bigint }>>(
      Prisma.sql`
        UPDATE file_blobs fb
        SET state = 'deleting', orphaned_at = NOW(), updated_at = NOW()
        WHERE fb.id = ANY(${lockedIds}::uuid[])
          AND fb.state = 'active'
          AND NOT EXISTS (SELECT 1 FROM file_objects fo WHERE fo.blob_id = fb.id)
          AND NOT EXISTS (SELECT 1 FROM file_versions fv WHERE fv.blob_id = fb.id)
          AND NOT EXISTS (SELECT 1 FROM file_derivatives fd WHERE fd.blob_id = fb.id)
        RETURNING fb.id, fb.storage_key, fb.size
      `,
    );

    return marked.map((row) => ({
      id: row.id,
      storageKey: row.storage_key,
      size: Number(row.size),
    }));
  }

  /**
   * Удаляет строки `file_blobs` строго по переданным `id` в состоянии `deleting`
   * после подтверждённого удаления физических объектов из SILO.
   */
  async deleteDeletingByIds(ids: readonly string[]): Promise<number> {
    const unique = [...new Set(ids)].filter(Boolean);
    if (unique.length === 0) return 0;
    const count = await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM file_blobs
      WHERE id = ANY(${unique}::uuid[])
        AND state = 'deleting'
    `);
    return Number(count);
  }

  /**
   * Выбирает пачку зависших блобов в `state = 'deleting'` старше `olderThanMinutes`
   * для ночной страховочной дочистки (вне долгой транзакции БД); `skipIds` исключает
   * head-of-line блокировку проблемными ключами между пачками прогона.
   */
  async findStuckDeleting(
    olderThanMinutes: number,
    limit: number,
    skipIds: readonly string[] = [],
  ): Promise<DeletingBlobRef[]> {
    const skipClause =
      skipIds.length > 0 ? Prisma.sql`AND NOT (id = ANY(${[...skipIds]}::uuid[]))` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; storage_key: string; size: bigint }>
    >(Prisma.sql`
      SELECT id, storage_key, size
      FROM file_blobs
      WHERE state = 'deleting'
        AND orphaned_at IS NOT NULL
        AND orphaned_at < NOW() - make_interval(mins => ${olderThanMinutes})
        ${skipClause}
      ORDER BY orphaned_at ASC, id ASC
      LIMIT ${limit}
    `);
    return rows.map((row) => ({
      id: row.id,
      storageKey: row.storage_key,
      size: Number(row.size),
    }));
  }

  /**
   * Возвращает суммарный размер `active`-блобов из `blobIds`, на которые после удаления
   * больше не осталось неконфиденциальных ссылок (анти-оракул `freedBytes` для админа
   * без `correspondence.view_confidential`; сами физические блобы при этом НЕ удаляются).
   * При передаче `isConfidentialRootIds` выполняет must-be-fresh проверку всех оставшихся
   * корней `COALESCE(fo.derived_from, fo.id)` (закрывает неиндексированные файлы и миниатюры);
   * иначе использует fail-closed проверку `EXISTS (... NOT fui.confidential)` по корню.
   */
  async sumBytesWithoutVisibleRefsInTx(
    tx: TransactionClient,
    blobIds: Iterable<string>,
    isConfidentialRootIds?: (rootIds: string[]) => Promise<Set<string>>,
  ): Promise<number> {
    const ids = [...new Set(blobIds)].filter(Boolean);
    if (ids.length === 0) return 0;

    if (isConfidentialRootIds) {
      const refRows = await tx.$queryRaw<
        Array<{ blob_id: string; size: bigint; root_id: string }>
      >(Prisma.sql`
        WITH refs AS (
          SELECT fo.blob_id, COALESCE(fo.derived_from, fo.id) AS root_id
          FROM file_objects fo
          WHERE fo.blob_id = ANY(${ids}::uuid[])
          UNION
          SELECT fv.blob_id, COALESCE(fo.derived_from, fo.id) AS root_id
          FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fv.blob_id = ANY(${ids}::uuid[])
          UNION
          SELECT fd.blob_id, COALESCE(fo.derived_from, fo.id) AS root_id
          FROM file_derivatives fd
          INNER JOIN file_objects fo ON fo.id = fd.file_object_id
          WHERE fd.blob_id = ANY(${ids}::uuid[])
        )
        SELECT fb.id AS blob_id, fb.size, r.root_id
        FROM file_blobs fb
        INNER JOIN refs r ON r.blob_id = fb.id
        WHERE fb.id = ANY(${ids}::uuid[]) AND fb.state = 'active'
      `);
      if (refRows.length === 0) return 0;
      const rootIds = [...new Set(refRows.map((r) => r.root_id))];
      const confidentialRoots = await isConfidentialRootIds(rootIds);
      const byBlob = new Map<string, { size: number; hasVisible: boolean }>();
      for (const r of refRows) {
        const entry = byBlob.get(r.blob_id) ?? { size: Number(r.size), hasVisible: false };
        if (!confidentialRoots.has(r.root_id)) entry.hasVisible = true;
        byBlob.set(r.blob_id, entry);
      }
      let extraBytes = 0;
      for (const entry of byBlob.values()) {
        if (!entry.hasVisible) extraBytes += entry.size;
      }
      return extraBytes;
    }

    const rows = await tx.$queryRaw<Array<{ bytes: bigint }>>(Prisma.sql`
      SELECT COALESCE(SUM(fb.size), 0)::bigint AS bytes
      FROM file_blobs fb
      WHERE fb.id = ANY(${ids}::uuid[])
        AND fb.state = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM file_objects fo
          WHERE fo.blob_id = fb.id
            AND EXISTS (SELECT 1 FROM file_usage_index fui WHERE fui.file_id = COALESCE(fo.derived_from, fo.id) AND NOT fui.confidential)
        )
        AND NOT EXISTS (
          SELECT 1 FROM file_versions fv
          INNER JOIN file_objects fo ON fo.id = fv.file_object_id
          WHERE fv.blob_id = fb.id
            AND EXISTS (SELECT 1 FROM file_usage_index fui WHERE fui.file_id = COALESCE(fo.derived_from, fo.id) AND NOT fui.confidential)
        )
        AND NOT EXISTS (
          SELECT 1 FROM file_derivatives fd
          INNER JOIN file_objects fo ON fo.id = fd.file_object_id
          WHERE fd.blob_id = fb.id
            AND EXISTS (SELECT 1 FROM file_usage_index fui WHERE fui.file_id = COALESCE(fo.derived_from, fo.id) AND NOT fui.confidential)
        )
    `);
    return Number(rows[0]?.bytes ?? 0);
  }
}
