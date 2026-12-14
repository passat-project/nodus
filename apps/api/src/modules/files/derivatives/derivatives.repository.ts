import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { Prisma } from '../../../generated/prisma/client.js';

/** Строка производной (`file_derivatives`, #139, #1504). */
export interface FileDerivativeRow {
  id: string;
  fileObjectId: string;
  version: number;
  kind: string;
  status: string;
  key: string | null;
  /** Ссылка на физический CAS-блоб производной (#1504); null для legacy/pending. */
  blobId: string | null;
  /** SHA-256 исходного файла (только для открытых неконфиденциальных файлов). */
  sourceSha256: string | null;
  size: number;
  mime: string;
  error: string | null;
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Кандидат-донор готовой PDF-производной для переиспользования открытым дублем (#1504). */
export interface DerivativeDonorCandidate {
  fileObjectId: string;
  blobId: string;
  key: string;
  size: number;
  mime: string;
}

/**
 * Репозиторий производных файлов (#139, #1504): upsert-семантика (уникальность
 * `(fileObjectId, version, kind)`), поддержка CAS `blobId`/`sourceSha256` и
 * поиск открытых кандидатов-доноров для переиспользования готовых PDF без Gotenberg.
 */
@Injectable()
export class DerivativesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async find(
    fileObjectId: string,
    version: number,
    kind: string,
    tx?: TransactionClient,
  ): Promise<FileDerivativeRow | null> {
    return (tx ?? this.prisma).fileDerivative.findUnique({
      where: { fileObjectId_version_kind: { fileObjectId, version, kind } },
    });
  }

  /** Строка pending создаётся при постановке в очередь; ready не откатывается. */
  async ensurePending(input: {
    fileObjectId: string;
    version: number;
    kind: string;
  }): Promise<void> {
    await this.prisma.fileDerivative.upsert({
      where: {
        fileObjectId_version_kind: {
          fileObjectId: input.fileObjectId,
          version: input.version,
          kind: input.kind,
        },
      },
      create: { ...input, mime: 'application/pdf', status: 'pending' },
      update: {},
    });
  }

  /**
   * Помечает производную готовой (поддерживает работу внутри транзакции `tx`
   * для атомарной привязки CAS-блоба, Р5, #1504).
   */
  async markReady(
    input: {
      fileObjectId: string;
      version: number;
      kind: string;
      key: string;
      blobId?: string | null;
      sourceSha256?: string | null;
      size: number;
    },
    tx?: TransactionClient,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    await db.fileDerivative.update({
      where: {
        fileObjectId_version_kind: {
          fileObjectId: input.fileObjectId,
          version: input.version,
          kind: input.kind,
        },
      },
      data: {
        status: 'ready',
        key: input.key,
        blobId: input.blobId ?? null,
        sourceSha256: input.sourceSha256 ?? null,
        size: input.size,
        error: null,
        attempts: { increment: 1 },
      },
    });
  }

  async markFailed(
    input: { fileObjectId: string; version: number; kind: string },
    error: string,
  ): Promise<void> {
    await this.prisma.fileDerivative.updateMany({
      where: {
        fileObjectId: input.fileObjectId,
        version: input.version,
        kind: input.kind,
      },
      data: { status: 'failed', error: error.slice(0, 500), attempts: { increment: 1 } },
    });
  }

  /**
   * Ищет до `limit` готовых CAS-производных с тем же `source_sha256` у живых
   * незаражённых файлов того же владельца `ownerId` (исключая `excludeFileId`).
   * Ограничение по `ownerId` исключает межпользовательский оракул `/CreationDate` и утечку
   * из секретных проектов/личных чатов; `isTextDenied` перепроверяется в `tx` (ADR-0050).
   */
  async findReadyCandidatesBySourceSha256(
    sourceSha256: string,
    kind: string,
    excludeFileId: string,
    ownerId: string,
    limit = 5,
  ): Promise<DerivativeDonorCandidate[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        file_object_id: string;
        blob_id: string;
        key: string;
        size: number;
        mime: string;
      }>
    >(Prisma.sql`
      SELECT fd.file_object_id, fd.blob_id, fd.key, fd.size, fd.mime
      FROM file_derivatives fd
      INNER JOIN file_objects fo ON fo.id = fd.file_object_id
      INNER JOIN file_blobs fb ON fb.id = fd.blob_id
      WHERE fd.source_sha256 = ${sourceSha256}
        AND fd.kind = ${kind}
        AND fd.status = 'ready'
        AND fd.blob_id IS NOT NULL
        AND fd.key IS NOT NULL
        AND fd.file_object_id <> ${excludeFileId}::uuid
        AND fo.owner_id = ${ownerId}::uuid
        AND fo.deleted_at IS NULL
        AND fo.scan_status <> 'infected'
        AND fb.state = 'active'
      ORDER BY fd.created_at DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => ({
      fileObjectId: r.file_object_id,
      blobId: r.blob_id,
      key: r.key,
      size: Number(r.size),
      mime: r.mime,
    }));
  }
}
