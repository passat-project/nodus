// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskDetail, type TaskResult } from '@nodus/contracts';

import { ViewerHostProvider } from '../../../../shared/files/viewer-host.js';
import { TaskResultSection } from '../task-result.js';
import { TaskResultFloatingCard } from './task-result-floating-card.js';
import { TaskResultPanelProvider } from './task-result-panel-context.js';

const mockFetchNextPage = vi.fn();
const mockDeleteMutate = vi.fn();
const mockSaveMutate = vi.fn();
const mockUpdateMutate = vi.fn();

const RESULT_1: TaskResult = {
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Первый итог',
  messageIds: [],
  attachmentIds: [],
  fileIds: [],
  files: [],
  author: { id: 'u1', displayName: 'Анна Ночная', avatarUrl: null },
  createdAt: '2026-12-24T12:00:00.000Z',
  updatedAt: '2026-12-24T12:05:00.000Z',
  canEdit: true,
  canDelete: true,
};

const RESULT_2: TaskResult = {
  ...RESULT_1,
  id: '22222222-2222-4222-8222-222222222222',
  text: 'Второй итог',
  updatedAt: null,
};

vi.mock('../../api/task-results-api.js', () => ({
  useTaskResultsPages: () => ({
    data: { pages: [{ items: [RESULT_1, RESULT_2], nextCursor: 'c2' }] },
    isLoading: false,
    hasNextPage: true,
    isFetchingNextPage: false,
    fetchNextPage: mockFetchNextPage,
  }),
  useDeleteTaskResult: () => ({ mutate: mockDeleteMutate, isPending: false }),
  useSaveTaskResult: () => ({ mutate: mockSaveMutate, isPending: false }),
  useUpdateTaskResult: () => ({ mutate: mockUpdateMutate, isPending: false }),
}));

vi.mock('../../../../shared/chat/chat-queries.js', () => ({
  useTaskConversation: () => ({ data: { id: 'conv-1' } }),
}));

vi.mock('../../../../shared/chat/composer-mention-autocomplete.js', () => ({
  useMentionAutocomplete: () => ({ candidates: [], active: 0, setActive: vi.fn() }),
  MentionAutocompletePanel: () => null,
}));

vi.mock('./task-result-rich-editor.js', () => ({
  TaskResultRichEditor: ({
    value,
    onChange,
    placeholder,
  }: {
    value: string;
    onChange: (next: string) => void;
    placeholder?: string;
  }) => (
    <textarea
      aria-label={placeholder ?? 'result-editor'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

const TASK: TaskDetail = {
  id: 'task-1',
  number: 7,
  title: 'Задача с результатами',
  result: RESULT_1,
  resultsCount: 3,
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

describe('TaskResultFloatingCard + TaskResultsListView (#1848)', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    mockFetchNextPage.mockReset();
    mockDeleteMutate.mockReset();
    mockSaveMutate.mockReset();
    mockUpdateMutate.mockReset();
  });

  it('открывает панель «Все результаты», догружает страницу, разворачивает, переходит в редактор и закрывается по Escape', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ViewerHostProvider open={vi.fn()}>
          <div data-task-card-surface="">
            <TaskResultPanelProvider>
              <TaskResultSection task={TASK} onOpenChat={vi.fn()} />
              <TaskResultFloatingCard task={TASK} onOpenChat={vi.fn()} />
            </TaskResultPanelProvider>
          </div>
        </ViewerHostProvider>
      </QueryClientProvider>,
    );

    // Открываем панель «Все результаты» через строку «Показать ещё 2 результата».
    fireEvent.click(screen.getByText(/Показать ещё 2 результата/i));
    expect(screen.getByTestId('result-floating-card')).toBeTruthy();
    expect(screen.getByText('Второй итог')).toBeTruthy();

    // Кнопка «Показать ещё результаты» догружает следующую страницу курсора.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultLoadMore }));
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1);

    // Разворачиваем и сворачиваем панель поверх карточки задачи.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultExpand }));
    expect(screen.getByRole('button', { name: ui.tasks.resultCollapse })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultCollapse }));

    // Переходим в редактор «Добавить результат», возвращаемся по Escape к списку, затем закрываем по Escape.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultAdd }));
    expect(screen.getByText(ui.tasks.resultCreateTitle)).toBeTruthy();

    // При открытом выпадающем списке `@`-упоминаний (`role="listbox"`) Escape не закрывает панель.
    const listbox = document.createElement('div');
    listbox.setAttribute('role', 'listbox');
    document.body.appendChild(listbox);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText(ui.tasks.resultCreateTitle)).toBeTruthy();
    listbox.remove();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText(ui.tasks.resultAllTitle)).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('result-floating-card')).toBeNull();
  });

  it('открывает панель создания по клику на «Добавить ещё результат» и закрывает по клику на backdrop', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ViewerHostProvider open={vi.fn()}>
          <TaskResultPanelProvider>
            <TaskResultSection task={TASK} />
            <TaskResultFloatingCard task={TASK} />
          </TaskResultPanelProvider>
        </ViewerHostProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText(ui.tasks.resultAddMore));
    expect(screen.getByText(ui.tasks.resultCreateTitle)).toBeTruthy();

    fireEvent.click(screen.getByTestId('result-floating-backdrop'));
    expect(screen.queryByTestId('result-floating-card')).toBeNull();
  });

  it('защищает несохранённый черновик результата диалогом подтверждения по Esc, ×, «Назад» и подложке (#1968)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ViewerHostProvider open={vi.fn()}>
          <div data-task-card-surface="">
            <TaskResultPanelProvider>
              <TaskResultSection task={TASK} onOpenChat={vi.fn()} />
              <TaskResultFloatingCard task={TASK} onOpenChat={vi.fn()} />
            </TaskResultPanelProvider>
          </div>
        </ViewerHostProvider>
      </QueryClientProvider>,
    );

    // Открываем список → редактор, чтобы была доступна кнопка «Назад».
    fireEvent.click(screen.getByText(/Показать ещё 2 результата/i));
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultAdd }));
    const editor = await screen.findByLabelText(ui.tasks.resultPlaceholder);
    fireEvent.change(editor, { target: { value: 'Несохранённый черновик итога' } });

    // 1. Escape спрашивает подтверждение, «Остаться» сохраняет редактор.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText(ui.tasks.unsavedDraftTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.unsavedDraftStay }));
    expect(screen.queryByText(ui.tasks.unsavedDraftTitle)).toBeNull();
    expect((screen.getByLabelText(ui.tasks.resultPlaceholder) as HTMLTextAreaElement).value).toBe(
      'Несохранённый черновик итога',
    );

    // 2. Кнопка «×» спрашивает подтверждение.
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(screen.getByText(ui.tasks.unsavedDraftTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.unsavedDraftStay }));

    // 3. Клик по подложке спрашивает подтверждение.
    fireEvent.click(screen.getByTestId('result-floating-backdrop'));
    expect(screen.getByText(ui.tasks.unsavedDraftTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.unsavedDraftStay }));

    // 4. Кнопка «Назад» спрашивает подтверждение, а «Закрыть без сохранения» возвращает к списку.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultCreateTitle }));
    expect(screen.getByText(ui.tasks.unsavedDraftTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.unsavedDraftDiscard }));
    expect(screen.getByText(ui.tasks.resultAllTitle)).toBeTruthy();
  });
});
