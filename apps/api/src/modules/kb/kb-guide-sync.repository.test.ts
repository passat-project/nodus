import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { KbGuideSyncRepository } from './kb-guide-sync.repository.js';

/**
 * Юнит-тесты `KbGuideSyncRepository` (#1209):
 * проверяем параметры advisory-лока, поиск автора с fallback, upsert системного
 * пространства и запись/обновление/архивацию страниц с ревизиями.
 */

function makeTx() {
  return {
    $executeRaw: vi.fn().mockResolvedValue(1),
    user: { findFirst: vi.fn() },
    kbSpace: { upsert: vi.fn().mockResolvedValue(undefined) },
    kbPage: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
    },
    kbPageRevision: { create: vi.fn().mockResolvedValue(undefined) },
  };
}

describe('KbGuideSyncRepository (#1209)', () => {
  const repo = new KbGuideSyncRepository();

  it('lockSync выполняет pg_advisory_xact_lock', async () => {
    const tx = makeTx();
    await repo.lockSync(tx as unknown as TransactionClient);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('findSystemAuthorId берёт admin@nodus.by, иначе первого активного пользователя', async () => {
    const tx1 = makeTx();
    tx1.user.findFirst.mockResolvedValueOnce({ id: 'admin-id' });
    expect(await repo.findSystemAuthorId(tx1 as unknown as TransactionClient)).toBe('admin-id');
    expect(tx1.user.findFirst).toHaveBeenCalledTimes(1);

    const tx2 = makeTx();
    tx2.user.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'first-id' });
    expect(await repo.findSystemAuthorId(tx2 as unknown as TransactionClient)).toBe('first-id');
    expect(tx2.user.findFirst).toHaveBeenCalledTimes(2);

    const tx3 = makeTx();
    tx3.user.findFirst.mockResolvedValue(null);
    expect(await repo.findSystemAuthorId(tx3 as unknown as TransactionClient)).toBeNull();
  });

  it('upsertSystemSpace всегда выставляет isSystem: true и readMode: all', async () => {
    const tx = makeTx();
    await repo.upsertSystemSpace(
      tx as unknown as TransactionClient,
      {
        id: '00000000-0000-4000-8000-00000000b001',
        slug: 'rukovodstvo-po-nodus',
        name: 'Руководство по Nodus',
        description: 'Описание',
        icon: 'book-open',
        tone: 1,
      },
      'actor-1',
    );
    expect(tx.kbSpace.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ isSystem: true, readMode: 'all', archivedAt: null }),
        create: expect.objectContaining({
          isSystem: true,
          readMode: 'all',
          createdById: 'actor-1',
        }),
      }),
    );
  });

  it('findSpacePages, createPage, updatePage (с/без ревизии) и archivePage вызывают Prisma корректно', async () => {
    const tx = makeTx();
    const now = new Date('2026-12-10T10:00:00.000Z');
    await repo.findSpacePages(tx as unknown as TransactionClient, 'space-1');
    expect(tx.kbPage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: 'space-1' } }),
    );

    await repo.createPage(tx as unknown as TransactionClient, {
      id: 'page-1',
      spaceId: 'space-1',
      parentId: null,
      kind: 'page',
      title: 'Статья',
      contentMarkdown: 'Текст',
      contentSha: 'a'.repeat(64),
      sortOrder: 0,
      isPinned: true,
      actorId: 'actor-1',
      now,
    });
    expect(tx.kbPage.create).toHaveBeenCalledTimes(1);
    expect(tx.kbPageRevision.create).toHaveBeenCalledTimes(1);

    await repo.updatePage(tx as unknown as TransactionClient, {
      id: 'page-1',
      parentId: null,
      title: 'Статья 2',
      contentMarkdown: 'Новый текст',
      contentSha: 'b'.repeat(64),
      sortOrder: 1,
      isPinned: false,
      nextVersion: 2,
      recordRevision: true,
      actorId: 'actor-1',
      now,
    });
    expect(tx.kbPageRevision.create).toHaveBeenCalledTimes(2);

    await repo.updatePage(tx as unknown as TransactionClient, {
      id: 'page-1',
      parentId: null,
      title: 'Статья 2',
      contentMarkdown: 'Новый текст',
      contentSha: 'b'.repeat(64),
      sortOrder: 2,
      isPinned: false,
      nextVersion: 2,
      recordRevision: false,
      actorId: 'actor-1',
      now,
    });
    expect(tx.kbPageRevision.create).toHaveBeenCalledTimes(2);

    await repo.archivePage(tx as unknown as TransactionClient, 'page-1', 'actor-1', now);
    expect(tx.kbPage.update).toHaveBeenLastCalledWith({
      where: { id: 'page-1' },
      data: { status: 'archived', archivedAt: now, updatedById: 'actor-1' },
    });
  });
});
