import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import { VaultGalleryRepository, type GalleryAttachmentRow } from './vault-gallery.repository.js';

/** Unit-тесты репозитория сквозной медиа-галереи (#1465). */
function makeRow(id: string, seq: bigint, sortOrder = 0): GalleryAttachmentRow {
  return {
    id,
    fileId: `f-${id}`,
    name: `${id}.jpg`,
    size: 100,
    mime: 'image/jpeg',
    kind: 'image',
    width: 800,
    height: 600,
    durationMs: null,
    waveform: null,
    transcriptStatus: 'none',
    transcriptText: null,
    thumbFileId: null,
    sortOrder,
    messageId: `m-${seq}`,
    threadRootId: null,
    seq,
    authorId: 'u-1',
    messageCreatedAt: new Date('2026-12-12T10:00:00.000Z'),
    caption: '',
    textFormat: 'plain',
  };
}

describe('VaultGalleryRepository (#1465)', () => {
  it('findAnchor возвращает найденную строку или null и поддерживает все kind/scope', async () => {
    const row = makeRow('att-1', 10n);
    const $queryRaw = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    const repo = new VaultGalleryRepository({ $queryRaw } as unknown as PrismaService);

    const found = await repo.findAnchor('conv-1', 'att-1', {
      kind: 'image',
      scope: 'root',
      threadRootId: null,
    });
    expect(found).toEqual(row);

    const missing = await repo.findAnchor('conv-1', 'att-2', {
      kind: 'video',
      scope: 'thread',
      threadRootId: null,
    });
    expect(missing).toBeNull();
    expect($queryRaw).toHaveBeenCalledTimes(2);
  });

  it('listSlice разворачивает older в хронологию ASC и выставляет hasMore', async () => {
    const r3 = makeRow('att-3', 3n);
    const r2 = makeRow('att-2', 2n);
    const r1 = makeRow('att-1', 1n);
    // Репозиторий запрашивает limit + 1 в DESC и разворачивает page в ASC.
    const $queryRaw = vi.fn().mockResolvedValueOnce([r3, r2, r1]);
    const repo = new VaultGalleryRepository({ $queryRaw } as unknown as PrismaService);

    const result = await repo.listSlice(
      'conv-1',
      { kind: 'media', scope: 'thread', threadRootId: 'root-1', limit: 2 },
      { s: 5n, o: 0 },
      'older',
    );
    expect(result.hasMore).toBe(true);
    expect(result.rows.map((r) => r.id)).toEqual(['att-2', 'att-3']);
  });

  it('listSlice для newer сохраняет порядок ASC и обрезает хвост по limit', async () => {
    const r4 = makeRow('att-4', 4n);
    const r5 = makeRow('att-5', 5n);
    const $queryRaw = vi.fn().mockResolvedValueOnce([r4, r5]).mockResolvedValueOnce([r4]);
    const repo = new VaultGalleryRepository({ $queryRaw } as unknown as PrismaService);

    const withMore = await repo.listSlice(
      'conv-1',
      { kind: 'media', scope: 'all', threadRootId: null, limit: 1 },
      { s: 3n, o: 0 },
      'newer',
    );
    expect(withMore.hasMore).toBe(true);
    expect(withMore.rows.map((r) => r.id)).toEqual(['att-4']);

    const noCursor = await repo.listSlice(
      'conv-1',
      { kind: 'media', scope: 'all', threadRootId: null, limit: 5 },
      null,
      'newer',
    );
    expect(noCursor.hasMore).toBe(false);
    expect(noCursor.rows.map((r) => r.id)).toEqual(['att-4']);
  });
});
