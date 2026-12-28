// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { taskHierarchyStrings, ErrorCode, errorMessages, ui } from '@nodus/contracts';

const renderWithQuery = (el: ReactElement) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
  return {
    ...result,
    rerender: (next: ReactElement) =>
      result.rerender(<QueryClientProvider client={qc}>{next}</QueryClientProvider>),
  };
};

import { ApiError } from '../../../shared/api-client.js';

const quick = vi.hoisted(() => ({ run: vi.fn() }));
const branchState = vi.hoisted(() => ({
  branchError: null as unknown,
  relationsError: null as unknown,
  relationsItems: [] as Array<Record<string, unknown>>,
  root: {
    id: 't1',
    title: 'Корень',
    number: 1,
    hidden: false,
    stageName: 'В работе',
    stageColor: 'neutral',
    systemState: 'active',
    children: [] as Array<Record<string, unknown>>,
  },
}));

vi.mock('../api/tasks-api.js', () => ({
  useTaskBranch: () => ({ data: { root: branchState.root }, error: branchState.branchError }),
  useTaskRelations: () => ({
    data: { items: branchState.relationsItems },
    isLoading: false,
    error: branchState.relationsError,
  }),
}));

vi.mock('../../../shared/tasks/quick-create.js', () => ({
  useQuickCreate: () => quick,
}));

import { TaskBranchDrawer } from './task-branch-drawer.js';

/** Навигатор ветки (#843): Esc в быстром создании подзадачи гасит только
 *  строку ввода, а не карточку/слайдер под ней. */
describe('TaskBranchDrawer: Esc в быстром создании подзадачи', () => {
  afterEach(() => {
    cleanup();
    quick.run.mockClear();
    branchState.root.children = [];
    branchState.branchError = null;
    branchState.relationsError = null;
    branchState.relationsItems = [];
  });

  it('Esc отменяет ввод и не всплывает до карточки', () => {
    const onKeyDown = vi.fn();
    renderWithQuery(
      <div onKeyDown={onKeyDown}>
        <TaskBranchDrawer
          rootId="t1"
          currentId="t1"
          canBack={false}
          onBack={vi.fn()}
          onNavigate={vi.fn()}
          onClose={vi.fn()}
        />
      </div>,
    );

    const addBtn = screen.getByRole('button', { name: taskHierarchyStrings.branchMenuAddSubtask });
    fireEvent.click(addBtn);
    const input = screen.getByPlaceholderText(ui.tasks.subtaskPlaceholder);
    fireEvent.change(input, { target: { value: 'Подзадача' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.queryByPlaceholderText(ui.tasks.subtaskPlaceholder)).toBeNull();
    expect(quick.run).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it('показывает плейсхолдер «…» и блокирует клик для оптимистичного temp-узла, а при добавлении разворачивает свёрнутого родителя (#1892)', () => {
    branchState.root.children = [
      {
        id: 'temp-1',
        title: 'Оптимистичная',
        number: 0,
        hidden: false,
        stageName: 'Новая',
        stageColor: 'neutral',
        systemState: 'backlog',
        children: [],
      },
    ];
    const onNavigate = vi.fn();
    renderWithQuery(
      <TaskBranchDrawer
        rootId="t1"
        currentId="t1"
        canBack={false}
        onBack={vi.fn()}
        onNavigate={onNavigate}
        onClose={vi.fn()}
      />,
    );

    const tempBtn = screen.getByRole('button', { name: /Оптимистичная/ }) as HTMLButtonElement;
    expect(tempBtn.disabled).toBe(true);
    expect(tempBtn.textContent).toContain('…');
    expect(tempBtn.textContent).not.toContain('0');

    // Сворачиваем корень → добавляем новую подзадачу → корень автоматически разворачивается.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.collapseBranch }));
    expect(screen.queryByRole('button', { name: /Оптимистичная/ })).toBeNull();

    const addBtn = screen.getByRole('button', { name: taskHierarchyStrings.branchMenuAddSubtask });
    fireEvent.click(addBtn);
    const input = screen.getByPlaceholderText(ui.tasks.subtaskPlaceholder);
    fireEvent.change(input, { target: { value: 'Ещё одна' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(quick.run).toHaveBeenCalledWith({ title: 'Ещё одна', parentId: 't1' });
    expect(screen.getByRole('button', { name: /Оптимистичная/ })).not.toBeNull();
  });

  it('скрывает кэшированное дерево и связи при 404/403, оставляя шапку «Назад»/«Закрыть» живой (#1910)', () => {
    branchState.relationsItems = [
      {
        id: 'r1',
        kind: 'relates',
        direction: 'out',
        task: { id: 't2', title: 'Секретная связь', number: 2 },
      },
    ];
    const onBack = vi.fn();
    const onClose = vi.fn();
    const { rerender } = renderWithQuery(
      <TaskBranchDrawer
        rootId="t1"
        currentId="t1"
        canBack
        onBack={onBack}
        onNavigate={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.getByText('Корень')).not.toBeNull();

    // Потеря доступа к ветке (stale data остаётся в кэше, error = 404).
    branchState.branchError = new ApiError(ErrorCode.NOT_FOUND, 'Not found', 404);
    rerender(
      <TaskBranchDrawer
        rootId="t1"
        currentId="t1"
        canBack
        onBack={onBack}
        onNavigate={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.queryByText('Корень')).toBeNull();
    expect(screen.getByText(errorMessages[ErrorCode.NOT_FOUND])).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.navBack }));
    expect(onBack).toHaveBeenCalledTimes(1);

    // Переключаемся на вкладку «Связи» — сначала видна связь, при 403 скрывается заглушкой.
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.branchRelations }));
    expect(screen.getByText('Секретная связь')).not.toBeNull();

    branchState.relationsError = new ApiError(ErrorCode.FORBIDDEN, 'Forbidden', 403);
    rerender(
      <TaskBranchDrawer
        rootId="t1"
        currentId="t1"
        canBack
        onBack={onBack}
        onNavigate={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.queryByText('Секретная связь')).toBeNull();
    expect(screen.getByText(errorMessages[ErrorCode.NOT_FOUND])).not.toBeNull();
  });
});
