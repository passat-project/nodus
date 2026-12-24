// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import type { TaskListItem, TaskStageWithCount } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MergedKanbanColumn } from '../../../shared/lib/board/merged-columns.js';
import { useKanbanActions } from './use-kanban-actions.js';

const apiMock = vi.fn();
const openCardMock = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock('../../../shared/api-client.js', async () => {
  const actual = await vi.importActual<typeof import('../../../shared/api-client.js')>(
    '../../../shared/api-client.js',
  );
  return { ...actual, api: (...args: unknown[]) => apiMock(...args) };
});
vi.mock('../../../app/shell/use-card-stack.js', () => ({ useOpenCard: () => openCardMock }));
vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));
vi.mock('sonner', () => ({
  toast: {
    error: (...a: unknown[]) => toastError(...a),
    success: (...a: unknown[]) => toastSuccess(...a),
  },
}));
vi.mock('../../../shared/workflow/transition-window/transition-window.js', () => ({
  TransitionWindow: ({
    open,
    onCancel,
    onSubmit,
  }: {
    open: boolean;
    onCancel: () => void;
    onSubmit: (body: Record<string, unknown>) => void;
  }) =>
    open ? (
      <div data-testid="transition-window">
        <button type="button" onClick={onCancel}>
          Отмена окна
        </button>
        <button type="button" onClick={() => onSubmit({ form: { comment: 'Ок' } })}>
          Подтвердить окно
        </button>
      </div>
    ) : null,
}));

const TYPE_ID = 'type-1';
const mkStage = (
  id: string,
  name: string,
  order: number,
  systemState: 'backlog' | 'active',
  color: 'neutral' | 'info',
): TaskStageWithCount => ({
  id,
  name,
  order,
  systemState,
  color,
  outcome: null,
  typeId: TYPE_ID,
  count: 0,
  overdueCount: 0,
});

const STAGE_A = mkStage('stage-a', 'Ожидает', 0, 'backlog', 'neutral');
const STAGE_B = mkStage('stage-b', 'В работе', 1, 'active', 'info');
const STAGE_C = mkStage('stage-c', 'В работе (2)', 2, 'active', 'info');
const COLUMNS: MergedKanbanColumn[] = [
  { ...STAGE_A, stageIds: [STAGE_A.id], stagesByType: { [TYPE_ID]: [STAGE_A] } },
  { ...STAGE_B, stageIds: [STAGE_B.id], stagesByType: { [TYPE_ID]: [STAGE_B] } },
  {
    ...STAGE_B,
    id: 'merged-multi',
    stageIds: [STAGE_B.id, STAGE_C.id],
    stagesByType: { [TYPE_ID]: [STAGE_B, STAGE_C] },
  },
];

function makeTask(over: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: 'task-1',
    number: 1,
    title: 'Тестовая задача',
    type: { id: TYPE_ID, code: 'task', name: 'Задача', icon: 'square-check', color: 'neutral' },
    stage: {
      id: STAGE_A.id,
      name: STAGE_A.name,
      order: 0,
      systemState: 'backlog',
      color: 'neutral',
      outcome: null,
    },
    priority: 'normal',
    deadline: null,
    project: null,
    assignee: { id: 'u1', displayName: 'Иван', avatarUrl: null },
    creator: { id: 'u1', displayName: 'Иван', avatarUrl: null },
    checklistDone: 0,
    checklistTotal: 0,
    commentsCount: 0,
    spentMinutes: 0,
    ...over,
  } as TaskListItem;
}

function mockTaskAndTransitions(transitions: unknown[]) {
  apiMock.mockImplementation((url: string) => {
    if (url === '/tasks/task-1/transitions') return Promise.resolve(transitions);
    if (url === '/tasks/task-1') {
      return Promise.resolve({
        ...makeTask(),
        access: {
          canEdit: true,
          canDelete: false,
          canLogTime: true,
          canCheck: true,
          canManageParticipants: true,
        },
        customFields: {},
      });
    }
    return Promise.resolve({});
  });
}

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('useKanbanActions (#438)', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    apiMock.mockReset();
    openCardMock.mockReset();
    toastError.mockReset();
    toastSuccess.mockReset();
  });

  it('runPrimaryAction: выполняет переход без окна, действие без окна и открывает карточку для press', async () => {
    apiMock.mockResolvedValue({});
    const { result } = renderHook(() => useKanbanActions(COLUMNS), { wrapper: makeWrapper() });

    const cases = [
      { kind: 'transition' as const, id: 'tr-1', name: 'Взять в работу', needsForm: false },
      { kind: 'action' as const, id: 'act-1', name: 'Отметить', needsForm: false },
      { kind: 'press' as const, id: 'tr-press', name: 'Ознакомлен', needsForm: true },
    ];
    for (const c of cases) {
      await act(async () => {
        await result.current.runPrimaryAction(
          makeTask({ primaryAction: { ...c, blocked: false, blockedReason: null } }),
        );
      });
    }

    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/transitions/tr-1', {
      method: 'POST',
      body: {},
    });
    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/actions/act-1/press', {
      method: 'POST',
      body: {},
    });
    expect(toastSuccess).toHaveBeenCalled();
    expect(openCardMock).toHaveBeenCalledWith({ kind: 'task', id: 'task-1' });
  });

  it('handleBoardMove: перестановка в той же стадии, свободный переход, отказ без перехода', async () => {
    mockTaskAndTransitions([
      { id: 'tr-go', name: 'Взять', toStageId: STAGE_B.id, blockedBy: [], form: null },
    ]);
    const { result } = renderHook(() => useKanbanActions(COLUMNS), { wrapper: makeWrapper() });
    const onError = vi.fn();
    const onSettled = vi.fn();

    await act(async () => {
      result.current.handleBoardMove(
        makeTask(),
        { taskId: 'task-1', stageId: STAGE_A.id, index: 1 },
        { onError, onSettled },
      );
    });
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(apiMock).toHaveBeenCalledWith('/tasks/task-1', {
      method: 'PATCH',
      body: { stageId: STAGE_A.id, index: 1 },
    });

    await act(async () => {
      result.current.handleBoardMove(
        makeTask(),
        { taskId: 'task-1', stageId: STAGE_B.id, index: 0 },
        { onError, onSettled },
      );
    });
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/transitions/tr-go', {
        method: 'POST',
        body: {},
      }),
    );

    result.current.handleBoardMove(
      makeTask(),
      { taskId: 'task-1', stageId: 'unknown-col', index: 0 },
      { onError, onSettled },
    );
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('открывает окно перехода при DnD и откатывает при отмене; показывает выбор стадии при нескольких кандидатах', async () => {
    mockTaskAndTransitions([
      {
        id: 'tr-win',
        name: 'Отклонить',
        toStageId: STAGE_B.id,
        blockedBy: [],
        form: { enabled: true, sections: [{ kind: 'comment', required: true }] },
      },
    ]);
    const onError = vi.fn();
    const onSettled = vi.fn();

    function Host() {
      const actions = useKanbanActions(COLUMNS);
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              actions.handleBoardMove(
                makeTask(),
                { taskId: 'task-1', stageId: 'merged-multi', index: 0 },
                { onError, onSettled },
              )
            }
          >
            Дроп в мульти
          </button>
          {actions.dialogs}
        </div>
      );
    }

    const Wrapper = makeWrapper();
    render(
      <Wrapper>
        <Host />
      </Wrapper>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Дроп в мульти' }));
    fireEvent.click(await screen.findByRole('button', { name: STAGE_B.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Отмена окна' }));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Дроп в мульти' }));
    fireEvent.click(await screen.findByRole('button', { name: STAGE_B.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить окно' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/tasks/task-1/transitions/tr-win', {
        method: 'POST',
        body: { form: { comment: 'Ок' } },
      }),
    );
  });

  it('перезапись активного оверлея откатывает dnd предыдущего и выставляет hasActiveOverlay', async () => {
    const { result } = renderHook(() => useKanbanActions(COLUMNS), { wrapper: makeWrapper() });
    const first = { onError: vi.fn(), onSettled: vi.fn() };
    const second = { onError: vi.fn(), onSettled: vi.fn() };

    expect(result.current.hasActiveOverlay).toBe(false);

    // Первый DnD открывает выбор целевой стадии (мультиколонка).
    act(() => {
      result.current.handleBoardMove(
        makeTask({ id: 'task-1' }),
        { taskId: 'task-1', stageId: 'merged-multi', index: 0 },
        first,
      );
    });
    expect(result.current.hasActiveOverlay).toBe(true);
    expect(first.onError).not.toHaveBeenCalled();

    // Второй DnD перезаписывает оверлей — первый обязан откатиться и снять замок.
    act(() => {
      result.current.handleBoardMove(
        makeTask({ id: 'task-2' }),
        { taskId: 'task-2', stageId: 'merged-multi', index: 1 },
        second,
      );
    });
    expect(first.onError).toHaveBeenCalledTimes(1);
    expect(first.onSettled).toHaveBeenCalledTimes(1);
    expect(second.onError).not.toHaveBeenCalled();
    expect(result.current.hasActiveOverlay).toBe(true);
  });
});
