import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';

import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import { safeFileName } from '../../core/http/safe-file-name.js';
import type {
  FileStorageContent,
  FileStorageSaveInput,
} from '../../core/ports/file-storage.port.js';
import type { FileObjectRow, FilesRepository } from './files.repository.js';
import { safeContentType } from './safe-content-type.js';
import type { FileBlobsRepository } from './storage/file-blobs.repository.js';

/** Зависимости клонирования `FileObject` для изоляции доменов приватности (ADR-0050, #2006). */
export interface FileCloneDeps {
  repository: Pick<FilesRepository, 'findByIds' | 'createWithVersion'>;
  blobsRepo: Pick<FileBlobsRepository, 'lockActiveByIdInTx'>;
  txRunner: Pick<TransactionRunner, 'run'>;
  get: (fileId: string) => Promise<FileStorageContent | null>;
  save: (input: FileStorageSaveInput, content: Readable) => Promise<{ fileId: string }>;
  remove: (fileIds: string[]) => Promise<void>;
}

/**
 * Сортирует клонируемые файлы так, чтобы оригиналы создавались раньше своих
 * производных (`derivedFrom` — например, миниатюр `thumb_file_id`), позволяя
 * сразу перепривязать `derivedFrom` клона на новый `fileId`.
 */
function orderOriginalsFirst(rows: readonly FileObjectRow[]): FileObjectRow[] {
  const idSet = new Set(rows.map((r) => r.id));
  const roots: FileObjectRow[] = [];
  const children: FileObjectRow[] = [];
  for (const row of rows) {
    if (row.derivedFrom && idSet.has(row.derivedFrom)) {
      children.push(row);
    } else {
      roots.push(row);
    }
  }
  return [...roots, ...children];
}

/**
 * Клонирует набор `FileObject` в независимые логические файлы с новыми `fileId`
 * (ADR-0050, #2006):
 * - для CAS-файлов (`blobId !== null`) в короткой транзакции блокирует активный
 *   `FileBlob` (`FOR UPDATE`) и создаёт новый `FileObject` + `FileVersion v1` без S3 I/O;
 * - для legacy-файлов (или если активный блоб исчез в гонке) копирует поток в CAS
 *   через `get` → `save`;
 * - при ошибке посреди пачки удаляет уже созданные клоны (best-effort), не оставляя сирот.
 */
export async function cloneFileObjects(
  deps: FileCloneDeps,
  fileIds: readonly string[],
  ownerId: string,
): Promise<Map<string, string>> {
  const uniqueIds = [...new Set(fileIds)];
  if (uniqueIds.length === 0) return new Map();

  const rows = (await deps.repository.findByIds(uniqueIds)).filter(
    (row) => row.scanStatus !== 'infected',
  );
  if (rows.length === 0) return new Map();

  const ordered = orderOriginalsFirst(rows);
  const cloned = new Map<string, string>();
  const createdIds: string[] = [];

  try {
    for (const row of ordered) {
      const mappedDerivedFrom =
        row.derivedFrom !== null ? (cloned.get(row.derivedFrom) ?? null) : null;
      const safeName = safeFileName(row.name);
      const safeMime = safeContentType(row.mime);

      let newId: string | null = null;
      if (row.blobId) {
        newId = await deps.txRunner.run(async (tx: TransactionClient) => {
          const blob = await deps.blobsRepo.lockActiveByIdInTx(tx, row.blobId!);
          if (!blob) return null;
          const candidateId = randomUUID();
          await deps.repository.createWithVersion(
            {
              id: candidateId,
              ownerId,
              bucket: blob.bucket,
              key: blob.storageKey,
              blobId: blob.id,
              name: safeName,
              mime: safeMime,
              size: row.size,
              derivedFrom: mappedDerivedFrom,
            },
            tx,
          );
          return candidateId;
        });
      }

      if (!newId) {
        const content = await deps.get(row.id);
        if (!content) continue;
        const saved = await deps.save(
          {
            ownerId,
            name: content.name,
            mime: content.mime,
            size: content.size,
            ...(mappedDerivedFrom ? { derivedFrom: mappedDerivedFrom } : {}),
          },
          content.stream,
        );
        newId = saved.fileId;
      }

      cloned.set(row.id, newId);
      createdIds.push(newId);
    }
    return cloned;
  } catch (err) {
    if (createdIds.length > 0) {
      await deps.remove(createdIds).catch(() => undefined);
    }
    throw err;
  }
}
