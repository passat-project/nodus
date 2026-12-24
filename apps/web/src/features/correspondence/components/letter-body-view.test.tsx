// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterAttachment, LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { LetterBodyView } from './letter-body-view.js';

vi.mock('../../../shared/files/file-viewer-body.js', () => ({
  FileViewerBody: ({ target, mode }: { target: { fileId: string }; mode: string }) => (
    <div data-testid="viewer" data-file={target.fileId} data-mode={mode} />
  ),
}));

const ATT_1: LetterAttachment = {
  id: 'att-1',
  fileId: 'file-1',
  name: 'draft-1.docx',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 1024,
  role: 'main',
  inline: false,
  contentId: null,
  url: '/files/file-1',
  pdfUrl: null,
  previewKind: 'office',
};

const ATT_2: LetterAttachment = {
  ...ATT_1,
  id: 'att-2',
  fileId: 'file-2',
  name: 'draft-2.docx',
  url: '/files/file-2',
};

function makeLetter(bodyId: string): LetterDetail {
  return {
    id: 'l-1',
    attachments: [ATT_1, ATT_2],
    body: { kind: 'document', attachmentId: bodyId },
    access: { canEditFiles: true },
  } as unknown as LetterDetail;
}

afterEach(cleanup);

describe('LetterBodyView (W2-28)', () => {
  it('сбрасывает режим редактирования ONLYOFFICE при смене attachment.id за счёт key={attachment.id}', () => {
    const { rerender } = render(<LetterBodyView letter={makeLetter('att-1')} />);
    expect(screen.getByTestId('viewer').getAttribute('data-mode')).toBe('view');

    // Включаем редактирование на первом вложении.
    fireEvent.click(screen.getByRole('button', { name: ui.letters.outgoing.editInOffice }));
    expect(screen.getByTestId('viewer').getAttribute('data-mode')).toBe('edit');

    // Переключаемся на другое вложение — AttachmentView ремаунтится, режим снова view.
    rerender(<LetterBodyView letter={makeLetter('att-2')} />);
    expect(screen.getByTestId('viewer').getAttribute('data-file')).toBe('file-2');
    expect(screen.getByTestId('viewer').getAttribute('data-mode')).toBe('view');

    // То же при переключении явного attachmentId.
    rerender(<LetterBodyView letter={makeLetter('att-2')} attachmentId="att-1" />);
    fireEvent.click(screen.getByRole('button', { name: ui.letters.outgoing.editInOffice }));
    expect(screen.getByTestId('viewer').getAttribute('data-mode')).toBe('edit');

    rerender(<LetterBodyView letter={makeLetter('att-2')} attachmentId="att-2" />);
    expect(screen.getByTestId('viewer').getAttribute('data-mode')).toBe('view');
  });
});
