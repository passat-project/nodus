// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const quick = vi.hoisted(() => ({ run: vi.fn() }));
const branchState = vi.hoisted(() => ({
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
  useTaskBranch: () => ({ data: { root: branchState.root } }),
  useTaskRelations: () => ({ data: [] }),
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
  });

  it('Esc отменяет ввод и не всплывает до карточки', () => {
    const onKeyDown = vi.fn();
    render(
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

    // Одноимённые кнопки: вкладка «Подзадачи» и «+» у строки — плюс последний.
    const addButtons = screen.getAllByRole('button', { name: ui.tasks.subtasks });
    fireEvent.click(addButtons.at(-1)!);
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
    render(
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

    const addButtons = screen.getAllByRole('button', { name: ui.tasks.subtasks });
    fireEvent.click(addButtons.at(-1)!);
    const input = screen.getByPlaceholderText(ui.tasks.subtaskPlaceholder);
    fireEvent.change(input, { target: { value: 'Ещё одна' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(quick.run).toHaveBeenCalledWith({ title: 'Ещё одна', parentId: 't1' });
    expect(screen.getByRole('button', { name: /Оптимистичная/ })).not.toBeNull();
  });
});
