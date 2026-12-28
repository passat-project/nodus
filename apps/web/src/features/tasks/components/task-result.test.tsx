// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskDetail, type TaskResult } from '@nodus/contracts';

import { ViewerHostProvider } from '../../../shared/files/viewer-host.js';
import { TaskResultFloatingCard } from './result-panel/task-result-floating-card.js';
import { TaskResultPanelProvider } from './result-panel/task-result-panel-context.js';
import { TaskResultSection } from './task-result.js';

vi.mock('../../../shared/chat/chat-queries.js', () => ({
  useTaskConversation: () => ({ data: { id: 'conv-1' } }),
}));

vi.mock('../../../shared/chat/message-lookup-api.js', () => ({
  useMessagesLookup: () => ({ data: undefined }),
  useBatchedMessagesLookup: () => new Map(),
}));

const mockResultsPages = vi.fn(() => ({
  data: { pages: [{ items: [] as TaskResult[], nextCursor: null }] },
  isLoading: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  fetchNextPage: vi.fn(),
}));

const mockDeleteMutate = vi.fn();

vi.mock('../api/task-results-api.js', () => ({
  useTaskResultsPages: () => mockResultsPages(),
  useSaveTaskResult: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateTaskResult: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteTaskResult: () => ({ mutate: mockDeleteMutate, isPending: false }),
}));

const RESULT_LATEST: TaskResult = {
  id: '11111111-1111-4111-8111-111111111111',
  text: 'Сдана финальная версия сметы',
  messageIds: [],
  attachmentIds: [],
  fileIds: [],
  files: [],
  author: { id: 'u1', displayName: 'Иванов Иван Иванович', avatarUrl: null },
  createdAt: '2026-12-24T14:05:00.000Z',
  updatedAt: null,
  canEdit: true,
  canDelete: true,
};

const RESULT_OLD: TaskResult = {
  ...RESULT_LATEST,
  id: '22222222-2222-4222-8222-222222222222',
  text: 'Промежуточный отчёт №1',
  createdAt: '2026-12-20T10:00:00.000Z',
};

function makeTask(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: 'task-1',
    number: 101,
    title: 'Проверка сметы',
    result: RESULT_LATEST,
    resultsCount: 4,
    access: {
      canEdit: true,
      canEditCustomFields: true,
      canDelegate: true,
      delegateAsObserver: false,
      canManageParticipants: true,
      canLogTime: true,
      canEditChecklist: true,
      canCheck: true,
      canCreateSubtask: true,
      canDelete: true,
      canUploadAttachments: true,
      canDeleteAnyAttachment: true,
    },
    attachments: [],
    ...overrides,
  } as unknown as TaskDetail;
}

function renderSection(task: TaskDetail) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ViewerHostProvider open={vi.fn()}>
        <div data-task-card-surface="">
          <TaskResultPanelProvider>
            <TaskResultSection task={task} />
            <TaskResultFloatingCard task={task} />
          </TaskResultPanelProvider>
        </div>
      </ViewerHostProvider>
    </QueryClientProvider>,
  );
}

describe('TaskResultSection + TaskResultFloatingCard (#1848)', () => {
  afterEach(() => {
    cleanup();
  });
  it('показывает только последний итог, строку «Показать ещё N результатов» и «Добавить ещё результат»', () => {
    mockResultsPages.mockReturnValue({
      data: { pages: [{ items: [RESULT_LATEST, RESULT_OLD], nextCursor: null }] },
      isLoading: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    });

    renderSection(makeTask({ result: RESULT_LATEST, resultsCount: 4 }));

    expect(screen.getByText('Сдана финальная версия сметы')).toBeTruthy();
    expect(screen.getByText('Иванов Иван')).toBeTruthy();
    expect(screen.getByTestId('task-result-show-all').textContent).toContain(
      'Показать ещё 3 результата',
    );
    expect(screen.getByTestId('task-result-add-more').textContent).toContain(
      ui.tasks.resultAddMore,
    );

    // Клик по «Показать ещё» открывает парящую панель «Все результаты» со списком карточек.
    fireEvent.click(screen.getByTestId('task-result-show-all'));
    expect(screen.getByTestId('result-floating-card')).toBeTruthy();
    expect(screen.getByText(ui.tasks.resultAllTitle)).toBeTruthy();
    expect(screen.getByText('Промежуточный отчёт №1')).toBeTruthy();

    // Кнопка «Добавить результат» внутри панели переключает экран в режим создания.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultAdd }));
    expect(screen.getByText(ui.tasks.resultCreateTitle)).toBeTruthy();

    // Escape возвращает в список «Все результаты», повторный Escape закрывает панель.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText(ui.tasks.resultAllTitle)).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('result-floating-card')).toBeNull();
  });

  it('без итогов и с правом canCheck показывает кнопку «Добавить результат»', () => {
    renderSection(makeTask({ result: null, resultsCount: 0 }));
    expect(screen.getByTestId('task-result-add').textContent).toContain(ui.tasks.resultAdd);
    expect(screen.queryByTestId('task-result-show-all')).toBeNull();
  });

  it('без прав и без итогов показывает спокойный статус «Не указано»', () => {
    renderSection(
      makeTask({
        result: null,
        resultsCount: 0,
        access: {
          canEdit: false,
          canEditCustomFields: false,
          canDelegate: false,
          delegateAsObserver: false,
          canManageParticipants: false,
          canLogTime: false,
          canEditChecklist: false,
          canCheck: false,
          canCreateSubtask: false,
          canDelete: false,
          canUploadAttachments: false,
          canDeleteAnyAttachment: false,
        },
      }),
    );
    expect(screen.getByText(ui.common.notSet)).toBeTruthy();
  });
});
