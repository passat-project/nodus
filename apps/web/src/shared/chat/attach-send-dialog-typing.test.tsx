// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api-client.js', () => ({
  api: vi.fn(async () => ({})),
}));

// Полифил геометрии для ProseMirror scrollToSelection в jsdom (#720).
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: [][Symbol.iterator],
    }) as unknown as DOMRectList;
}

import * as typingEmitter from '../socket/typing-emitter.js';
import { AttachSendDialogHost } from './attach-send-dialog.js';
import { useChatDrafts, type PendingAttachment } from './chat-drafts.js';
import { useAttachSendDialog } from './dialog-stores.js';
import { registerScopeConversation } from './scope-conversations.js';

const CONV = '11111111-1111-4111-8111-111111111111';
const KEY = `conversation:${CONV}`;

/** Готовое вложение для проверки модального окна отправки файлов (#1880). */
const readyAttachment = (): PendingAttachment => ({
  localId: 'a',
  fileName: 'a.csv',
  mime: 'text/csv',
  size: 10,
  progress: 1,
  status: 'ready',
  attachment: {
    id: 'att-a',
    fileId: 'file-a',
    name: 'a.csv',
    size: 10,
    mime: 'text/csv',
    kind: 'file',
    url: null,
    thumbnailUrl: null,
    previewKind: 'file',
    pdfUrl: null,
    width: null,
    height: null,
  },
  objectUrl: null,
});

describe('attach-send-dialog: подавление «печатает…» (#1880)', () => {
  beforeEach(() => {
    useChatDrafts.setState({ drafts: {} });
    useAttachSendDialog.setState({ scope: null, caption: '' });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('ввод подписи в модальном окне отправки файла не отправляет emitTyping', () => {
    const typingSpy = vi.spyOn(typingEmitter, 'emitTyping');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    registerScopeConversation(KEY, CONV, true);
    useChatDrafts.getState().addAttachments(KEY, [readyAttachment()]);
    useAttachSendDialog.getState().open(KEY, '');

    render(
      <QueryClientProvider client={queryClient}>
        <AttachSendDialogHost />
      </QueryClientProvider>,
    );

    const caption = screen.getByRole('textbox', { name: 'Добавить подпись' });
    fireEvent.input(caption, { target: { textContent: 'подпись к файлу' } });
    expect(typingSpy).not.toHaveBeenCalled();
  });
});
