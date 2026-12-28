// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskDetail, type TaskResult } from '@nodus/contracts';

import { ViewerHostProvider } from '../../../../shared/files/viewer-host.js';
import { TaskResultEditorView } from './task-result-editor-view.js';

const mockSaveMutate = vi.fn();
const mockUpdateMutate = vi.fn();

vi.mock('../../api/task-results-api.js', () => ({
  useSaveTaskResult: () => ({ mutate: mockSaveMutate, isPending: false }),
  useUpdateTaskResult: () => ({ mutate: mockUpdateMutate, isPending: false }),
}));

vi.mock('../../../../shared/chat/composer-mention-autocomplete.js', () => ({
  useMentionAutocomplete: () => ({ candidates: [], active: 0, setActive: vi.fn() }),
  MentionAutocompletePanel: () => null,
}));

const TASK: TaskDetail = {
  id: 'task-1',
  number: 42,
  title: 'Тестовая задача',
  result: null,
  resultsCount: 0,
  access: {
    canEdit: true,
    canManageParticipants: true,
    canLogTime: true,
    canCheck: true,
    canDelete: true,
    canUploadAttachments: true,
    canDeleteAnyAttachment: true,
  },
  attachments: [],
} as unknown as TaskDetail;

const EDITING_RESULT: TaskResult = {
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Исходный результат',
  messageIds: [],
  attachmentIds: [],
  fileIds: ['22222222-2222-4222-8222-222222222222'],
  files: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      fileId: '22222222-2222-4222-8222-222222222222',
      name: 'отчёт.pdf',
      mime: 'application/pdf',
      size: 4096,
      previewKind: 'pdf',
      url: '/signed/report.pdf',
      pdfUrl: null,
    },
  ],
  author: { id: 'u1', displayName: 'Иван', avatarUrl: null },
  createdAt: '2026-12-24T12:00:00.000Z',
  updatedAt: null,
  canEdit: true,
  canDelete: true,
};

describe('TaskResultEditorView (#1848)', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    mockSaveMutate.mockReset();
    mockUpdateMutate.mockReset();
  });

  it('рендерит визуальный редактор, тулбар со скрепкой и @, файлы и сохраняет правку результата', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onDone = vi.fn();
    const onCancel = vi.fn();

    render(
      <QueryClientProvider client={qc}>
        <ViewerHostProvider open={vi.fn()}>
          <TaskResultEditorView
            task={TASK}
            editingResult={EDITING_RESULT}
            onDone={onDone}
            onCancel={onCancel}
          />
        </ViewerHostProvider>
      </QueryClientProvider>,
    );

    // Ждём загрузки ленивого редактора и появления кнопок тулбара (запас 15с под нагрузкой V8-coverage).
    await waitFor(
      () => expect(screen.getByRole('button', { name: ui.tasks.resultAttachFiles })).toBeTruthy(),
      { timeout: 15_000 },
    );
    expect(screen.getByRole('button', { name: ui.tasks.resultMentionUser })).toBeTruthy();
    expect(screen.getByText(/отчёт/)).toBeTruthy();

    // Проверяем все кнопки форматирования тулбара (сохраняют фокус на onMouseDown).
    const toolbarButtons = [
      ui.richText.bold,
      ui.richText.italic,
      ui.richText.underline,
      ui.richText.strike,
      ui.richText.bulletList,
      ui.richText.orderedList,
      ui.richText.taskList,
      ui.richText.blockquote,
      ui.richText.inlineCode,
      ui.tasks.resultMentionUser,
    ];
    for (const label of toolbarButtons) {
      const btn = screen.getByRole('button', { name: label });
      fireEvent.mouseDown(btn);
      fireEvent.click(btn);
    }

    // Проверяем drag-and-drop зону редактора (оверлей перетаскивания файлов).
    const dropContainer = screen.getByRole('toolbar').parentElement?.parentElement;
    if (dropContainer) {
      const dt = { types: ['Files'], files: [] };
      fireEvent.dragEnter(dropContainer, { dataTransfer: dt });
      fireEvent.dragOver(dropContainer, { dataTransfer: dt });
      fireEvent.dragLeave(dropContainer, { dataTransfer: dt });
      fireEvent.drop(dropContainer, { dataTransfer: dt });
    }

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    expect(mockUpdateMutate).toHaveBeenCalledWith(
      {
        resultId: EDITING_RESULT.id,
        body: expect.objectContaining({ fileIds: EDITING_RESULT.fileIds }),
      },
      expect.any(Object),
    );

    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
