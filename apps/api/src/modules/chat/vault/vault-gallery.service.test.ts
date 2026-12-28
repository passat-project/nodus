import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { GalleryAttachmentRow } from './vault-gallery.repository.js';
import { VaultGalleryService } from './vault-gallery.service.js';

/** Фабрика строки вложения галереи для детерминированных unit-тестов. */
function makeRow(overrides: Partial<GalleryAttachmentRow> = {}): GalleryAttachmentRow {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    fileId: '00000000-0000-4000-8000-000000000110',
    name: 'photo.jpg',
    size: 1024,
    mime: 'image/jpeg',
    kind: 'image',
    width: 1200,
    height: 800,
    durationMs: null,
    waveform: null,
    transcriptStatus: null,
    transcriptText: null,
    thumbFileId: '00000000-0000-4000-8000-000000000210',
    sortOrder: 0,
    messageId: '00000000-0000-4000-8000-000000001010',
    threadRootId: null,
    seq: 10n,
    authorId: '00000000-0000-4000-8000-000000009001',
    messageCreatedAt: new Date('2026-12-12T10:00:00.000Z'),
    caption: 'Фото с объекта',
    textFormat: 'markdown',
    ...overrides,
  };
}

describe('VaultGalleryService (#1465)', () => {
  const convId = '00000000-0000-4000-8000-000000000001';
  const userId = '00000000-0000-4000-8000-000000000099';
  const anchorId = '00000000-0000-4000-8000-000000000010';

  const repo = {
    findAnchor: vi.fn(),
    listSlice: vi.fn(),
  };
  const conversations = {
    findMembership: vi.fn(),
    findTaskId: vi.fn(),
    findTypeAndPermissions: vi.fn(),
  };
  const userProfiles = {
    findRefs: vi.fn(),
  };
  const signedUrls = {
    fileContentUrl: vi.fn((id: string) => `https://signed/${id}`),
  };
  const taskChat = {
    isDecider: vi.fn(),
    confidentialTaskIds: vi.fn(),
    canView: vi.fn(),
    projectIdAndClosed: vi.fn(),
  };
  const projectChat = {
    canView: vi.fn(),
    roster: vi.fn(),
  };

  let service: VaultGalleryService;

  beforeEach(() => {
    vi.clearAllMocks();
    conversations.findMembership.mockResolvedValue({ userId, role: 'member' });
    conversations.findTaskId.mockResolvedValue(null);
    conversations.findTypeAndPermissions.mockResolvedValue(null);
    userProfiles.findRefs.mockResolvedValue([
      { id: '00000000-0000-4000-8000-000000009001', displayName: 'Иван Петров', avatarUrl: null },
    ]);
    service = new VaultGalleryService(
      repo as never,
      conversations as never,
      userProfiles as never,
      signedUrls as never,
      taskChat as never,
      projectChat as never,
    );
  });

  it('возвращает двунаправленное окно around в хронологии ASC с курсорами и canForward=true', async () => {
    const olderRow = makeRow({
      id: '00000000-0000-4000-8000-000000000005',
      seq: 5n,
      sortOrder: 0,
      kind: 'image',
      caption: 'Старое фото',
      textFormat: 'plain',
    });
    const anchorRow = makeRow({ id: anchorId, seq: 10n, sortOrder: 1, kind: 'image' });
    const newerRow = makeRow({
      id: '00000000-0000-4000-8000-000000000015',
      seq: 15n,
      sortOrder: 0,
      kind: 'video',
      mime: 'video/mp4',
      durationMs: 12000,
      caption: 'Видео обхода',
    });
    repo.findAnchor.mockResolvedValue(anchorRow);
    repo.listSlice
      .mockResolvedValueOnce({ rows: [olderRow], hasMore: true })
      .mockResolvedValueOnce({ rows: [newerRow], hasMore: false });

    const page = await service.list(userId, convId, {
      kind: 'media',
      scope: 'all',
      aroundAttachmentId: anchorId,
      limit: 30,
    });

    expect(page.canForward).toBe(true);
    expect(page.items.map((item) => [item.id, item.mediaKind, item.seq])).toEqual([
      [olderRow.id, 'image', 5],
      [anchorRow.id, 'image', 10],
      [newerRow.id, 'video', 15],
    ]);
    expect(page.items[0]?.textFormat).toBe('plain');
    expect(page.items[1]?.textFormat).toBe('markdown');
    expect(page.items[2]?.caption).toBe('Видео обхода');
    expect(page.hasOlder).toBe(true);
    expect(page.hasNewer).toBe(false);
    expect(page.olderCursor).toBeTruthy();
    expect(page.newerCursor).toBeNull();
  });

  it('возвращает пустую страницу без ошибки, если якорь не найден в беседе/треде', async () => {
    repo.findAnchor.mockResolvedValue(null);

    const page = await service.list(userId, convId, {
      kind: 'media',
      scope: 'thread',
      threadRootId: '00000000-0000-4000-8000-000000000500',
      aroundAttachmentId: anchorId,
      limit: 30,
    });

    expect(page).toEqual({
      items: [],
      hasOlder: false,
      hasNewer: false,
      olderCursor: null,
      newerCursor: null,
      canForward: true,
    });
    expect(repo.listSlice).not.toHaveBeenCalled();
  });

  it('поддерживает догрузку в стороны older и newer по курсору', async () => {
    const row = makeRow({ id: anchorId, seq: 8n, sortOrder: 0 });
    repo.listSlice.mockResolvedValue({ rows: [row], hasMore: true });

    const cursor = Buffer.from(JSON.stringify({ s: 10, o: 0 }), 'utf8').toString('base64url');
    const olderPage = await service.list(userId, convId, {
      kind: 'image',
      scope: 'root',
      cursor,
      direction: 'older',
      limit: 20,
    });
    expect(olderPage.hasOlder).toBe(true);
    expect(olderPage.hasNewer).toBe(true);
    expect(olderPage.olderCursor).toBeTruthy();
    expect(olderPage.newerCursor).toBeTruthy();
    expect(repo.listSlice).toHaveBeenCalledWith(
      convId,
      { kind: 'image', scope: 'root', threadRootId: null, limit: 20 },
      { s: 10n, o: 0 },
      'older',
    );
  });

  it('пускает решающего задачи (readOnly) с canForward=false и отказывает 404 посторонним', async () => {
    conversations.findMembership.mockResolvedValue(null);
    conversations.findTaskId.mockResolvedValue('00000000-0000-4000-8000-000000000777');
    taskChat.isDecider.mockResolvedValue(true);
    repo.listSlice.mockResolvedValue({ rows: [], hasMore: false });

    const allowed = await service.list({ id: userId, permissions: [] }, convId, {
      kind: 'media',
      scope: 'all',
      limit: 30,
    });
    expect(allowed.canForward).toBe(false);

    taskChat.isDecider.mockResolvedValue(false);
    taskChat.canView.mockResolvedValue(true);
    taskChat.confidentialTaskIds.mockResolvedValue(new Set());
    const quietViewer = await service.list({ id: userId, permissions: ['task.view_all'] }, convId, {
      kind: 'media',
      scope: 'all',
      limit: 30,
    });
    expect(quietViewer.canForward).toBe(false);

    taskChat.canView.mockResolvedValue(false);
    await expect(
      service.list({ id: userId, permissions: [] }, convId, {
        kind: 'media',
        scope: 'all',
        limit: 30,
      }),
    ).rejects.toBeInstanceOf(DomainException);
  });

  it('классифицирует видеофайл (kind=file, mime=video/mp4) как mediaKind=video', async () => {
    const videoFileRow = makeRow({ kind: 'file', mime: 'video/mp4', name: 'clip.mp4' });
    repo.listSlice.mockResolvedValue({ rows: [videoFileRow], hasMore: false });

    const page = await service.list(userId, convId, {
      kind: 'video',
      scope: 'all',
      limit: 30,
    });
    expect(page.items[0]?.mediaKind).toBe('video');
  });

  it('отклоняет курсор с переполнением int4 (o > 2147483647) как 400 VALIDATION_FAILED', async () => {
    const overflowCursor = Buffer.from(JSON.stringify({ s: 1, o: 2_147_483_648 }), 'utf8').toString(
      'base64url',
    );
    await expect(
      service.list(userId, convId, {
        kind: 'media',
        scope: 'all',
        cursor: overflowCursor,
        direction: 'older',
        limit: 30,
      }),
    ).rejects.toBeInstanceOf(DomainException);
    expect(repo.listSlice).not.toHaveBeenCalled();
  });
});
