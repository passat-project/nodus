// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ui, type MessageAttachment } from '@nodus/contracts';

import { AttachmentCard } from './attachment-card.js';
import { attachmentsLayout } from './attachments.js';

afterEach(cleanup);

function makeAttachment(overrides: Partial<MessageAttachment> = {}): MessageAttachment {
  return {
    id: 'att-1',
    fileId: '55000000-0000-4000-8000-000000000101',
    name: 'video-demo.mp4',
    size: 184 * 1024 * 1024,
    mime: 'video/mp4',
    kind: 'video',
    url: null,
    thumbnailUrl: null,
    previewKind: 'video',
    pdfUrl: null,
    width: 1920,
    height: 1080,
    purged: true,
    ...overrides,
  };
}

describe('Заглушка удалённого администратором вложения (#1238)', () => {
  it('attachmentsLayout переводит purged-изображение в карточный список вместо галереи', () => {
    const layout = attachmentsLayout([makeAttachment({ kind: 'image', previewKind: 'image' })]);
    expect(layout.mode).toBe('list');
  });

  it('AttachmentCard рендерит некликабельную заглушку без ссылки скачивания', () => {
    const { container } = render(<AttachmentCard attachment={makeAttachment()} />);
    expect(screen.getByText('video-demo.mp4')).toBeTruthy();
    expect(
      screen.getByText(new RegExp(ui.chat.systemMessage.attachmentPurgedByAdmin)),
    ).toBeTruthy();
    expect(container.querySelector('a[download]')).toBeNull();
    expect(container.querySelector('[role="button"]')).toBeNull();
  });
});
