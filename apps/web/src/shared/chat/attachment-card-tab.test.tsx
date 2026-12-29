// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageAttachment } from '@nodus/contracts';

import { ViewerHostProvider } from '../files/viewer-host.js';
import { AttachmentCard } from './attachment-card.js';

const PDF_ATTACHMENT: MessageAttachment = {
  id: 'att-1',
  fileId: 'file-pdf-1',
  kind: 'file',
  name: 'Договор.pdf',
  mime: 'application/pdf',
  size: 204_800,
  url: '/api/v1/files/file-pdf-1/content',
  thumbnailUrl: null,
  width: null,
  height: null,
  durationMs: null,
  previewKind: 'pdf',
  pdfUrl: null,
};

describe('AttachmentCard: открытие в новой и фоновой вкладке (#2012)', () => {
  afterEach(() => {
    cleanup();
  });

  it('обычный клик открывает слайдер, Ctrl/Cmd/Shift+клик — новую вкладку, колёсико — фоновую вкладку', () => {
    const open = vi.fn();
    render(
      <ViewerHostProvider open={open} embedded={false}>
        <AttachmentCard attachment={PDF_ATTACHMENT} />
      </ViewerHostProvider>,
    );

    const card = screen.getByRole('button', { name: 'Договор.pdf' });

    fireEvent.click(card);
    expect(open).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ fileId: 'file-pdf-1', name: 'Договор.pdf' }),
    );

    fireEvent.click(card, { ctrlKey: true });
    expect(open).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ fileId: 'file-pdf-1', name: 'Договор.pdf' }),
      { newTab: true },
    );

    fireEvent.click(card, { shiftKey: true });
    expect(open).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ fileId: 'file-pdf-1', name: 'Договор.pdf' }),
      { newTab: true },
    );

    fireEvent.mouseDown(card, { button: 1 });
    fireEvent(card, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(open).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({ fileId: 'file-pdf-1', name: 'Договор.pdf' }),
      { newTab: true, background: true },
    );
  });
});
