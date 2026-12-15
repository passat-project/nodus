import { describe, expect, it } from 'vitest';
import { ui, type TaskAttachment } from '@nodus/contracts';

import { taskAttachmentsToVault, taskAttachmentVaultType } from './task-vault-items.js';

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Иван Петров',
  avatarUrl: null,
  status: 'active' as const,
};

const makeAtt = (over: Partial<TaskAttachment>): TaskAttachment => ({
  id: '22222222-2222-4222-8222-222222222221',
  fileId: '33333333-3333-4333-8333-333333333331',
  name: 'file.pdf',
  mime: 'application/pdf',
  size: 1024,
  previewKind: 'pdf',
  url: '/api/v1/files/1/content',
  pdfUrl: null,
  uploadedBy: USER,
  canDelete: true,
  createdAt: '2026-12-15T10:00:00.000Z',
  ...over,
});

describe('taskAttachmentsToVault (#495)', () => {
  it('раскладывает файлы задачи по категориям витрины и помечает источником без messageId', () => {
    const items = [
      makeAtt({ id: 'a1', fileId: 'f1', name: 'img.png', mime: 'image/png', previewKind: 'image' }),
      makeAtt({
        id: 'a2',
        fileId: 'f2',
        name: 'clip.mp4',
        mime: 'video/mp4',
        previewKind: 'video',
      }),
      makeAtt({ id: 'a3', fileId: 'f3', name: 'rec.ogg', mime: 'audio/ogg', previewKind: 'file' }),
      makeAtt({
        id: 'a4',
        fileId: 'f4',
        name: 'doc.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        previewKind: 'office',
      }),
    ];

    const { extraCounts, extraItems } = taskAttachmentsToVault(items);
    expect(extraCounts).toEqual({ image: 1, video: 1, audio: 1, document: 1, link: 0 });
    expect(extraItems).toHaveLength(4);
    for (const item of extraItems) {
      expect(item.messageId).toBeNull();
      expect(item.conversationId).toBeNull();
      expect(item.sourceLabel).toBe(ui.tasks.files.sourceLabel);
    }
    expect(extraItems[0]!.type).toBe('image');
    if (extraItems[0]!.type !== 'link') {
      expect(extraItems[0]!.attachment.thumbnailUrl).toBe('/api/v1/files/1/content');
    }
    if (extraItems[3]!.type !== 'link') {
      expect(extraItems[3]!.attachment.thumbnailUrl).toBeNull();
    }
  });

  it('taskAttachmentVaultType корректно классифицирует граничные MIME', () => {
    expect(taskAttachmentVaultType({ mime: 'image/webp', previewKind: 'image' })).toBe('image');
    expect(taskAttachmentVaultType({ mime: 'video/webm', previewKind: 'video' })).toBe('video');
    expect(taskAttachmentVaultType({ mime: 'audio/mpeg', previewKind: 'file' })).toBe('audio');
    expect(taskAttachmentVaultType({ mime: 'application/octet-stream', previewKind: 'file' })).toBe(
      'document',
    );
  });
});
