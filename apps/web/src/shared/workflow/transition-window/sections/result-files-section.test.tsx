// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ResultFilesSection } from './result-files-section.js';
import type { DraftFile, WindowDraft } from '../use-window-draft.js';

const { mutateAsync, uploadPromise } = vi.hoisted(() => ({
  mutateAsync: vi.fn(async () => ({ id: 'm1' })),
  uploadPromise: Promise.resolve({ id: 'a1', name: 'x.txt', kind: 'file' }),
}));

vi.mock('../../../chat/message-lookup-api.js', () => {
  const message = {
    id: 'm1',
    attachments: [
      { id: 'a1', name: 'one.jpg', kind: 'image' },
      { id: 'a2', name: 'two.pdf', kind: 'file' },
    ],
  };
  return { useMessagesLookup: () => ({ data: { items: [message] } }) };
});

vi.mock('../../../chat/send-message.js', () => ({
  useSendChatMessage: () => ({ mutateAsync }),
}));

vi.mock('../../../chat/upload-attachment.js', () => ({
  uploadAttachment: () => ({ promise: uploadPromise }),
}));

const draft = (patch: Partial<WindowDraft>): WindowDraft =>
  ({
    fields: {
      description: '',
      deadline: null,
      assigneeId: null,
      plannedMinutes: null,
      customFields: {},
    },
    time: { hours: '', minutes: '', comment: '', date: '' },
    resultText: '',
    files: [],
    messages: [],
    carried: [],
    carriedAttachments: [],
    comment: '',
    registration: null,
    ...patch,
  }) as WindowDraft;

function renderSection(
  draftValue: WindowDraft,
  handlers: {
    addFiles?: (entries: DraftFile[]) => void;
    toggleFile?: (messageId: string, attachmentId: string, files: DraftFile[]) => void;
    detachCarried?: (messageId: string, all: readonly string[], keep: DraftFile[]) => void;
  } = {},
) {
  return render(
    <ResultFilesSection
      section={{ kind: 'result_files', label: '', origin: 'form' }}
      conversationId="c1"
      draft={draftValue}
      addFiles={handlers.addFiles ?? vi.fn()}
      toggleFile={handlers.toggleFile ?? vi.fn()}
      detachCarried={handlers.detachCarried ?? vi.fn()}
      disabled={false}
    />,
  );
}

describe('ResultFilesSection (#965)', () => {
  it('крестик снимает только выбранный файл', () => {
    const toggleFile = vi.fn();
    renderSection(draft({ files: [{ messageId: 'm1', attachmentId: 'a2' }] }), { toggleFile });
    fireEvent.click(screen.getByRole('button', { name: /Убрать: two\.pdf/ }));
    expect(toggleFile).toHaveBeenCalledWith('m1', 'a2', []);
  });

  it('крестик перенесённой ревизии сохраняет остальные файлы сообщения', () => {
    const detachCarried = vi.fn();
    renderSection(draft({ carried: ['m1'], carriedAttachments: ['a1', 'a2'] }), {
      detachCarried,
    });
    fireEvent.click(screen.getByRole('button', { name: /Убрать: one\.jpg/ }));
    expect(detachCarried).toHaveBeenCalledWith(
      'm1',
      ['a1', 'a2'],
      [{ messageId: 'm1', attachmentId: 'a2' }],
    );
  });

  it('загрузка файла добавляет конкретное вложение в итог', async () => {
    const addFiles = vi.fn();
    const { container } = renderSection(draft({}), { addFiles });
    const input = container.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input!, {
      target: { files: [new File(['x'], 'x.txt', { type: 'text/plain' })] },
    });
    await waitFor(() =>
      expect(addFiles).toHaveBeenCalledWith([{ messageId: 'm1', attachmentId: 'a1' }]),
    );
  });
});
