// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { TaskBulkIsland } from './task-bulk-island.js';

// Сеть и сложные пикеры не нужны: проверяется состав кнопок и запуск действий.
const mutate = vi.hoisted(() => vi.fn());
vi.mock('../api/task-edit-api.js', () => ({
  useBulkTasks: () => ({ mutate, isPending: false }),
}));
vi.mock('../../../shared/api/task-stages.js', () => ({
  useTaskStages: () => ({ data: [{ id: 'stage-1', name: 'В работе', color: 'info' }] }),
}));
vi.mock('../../../shared/ui/people-picker.js', () => ({
  PeoplePicker: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../shared/ui/date-time-picker.js', () => ({
  DateTimePicker: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

afterEach(() => {
  cleanup();
  mutate.mockClear();
});

/** Минимальный снимок строки журнала: островку нужен только тип задачи. */
const task = (id: string, typeId: string) =>
  ({ id, type: { id: typeId, name: typeId } }) as unknown as TaskListItem;

/** Открывает меню клавиатурой (Radix: Enter на триггере) — без pointer-событий jsdom. */
const openMenu = (label: string) => {
  fireEvent.keyDown(screen.getByText(label).closest('button')!, { key: 'Enter' });
};

const sameType = () => (
  <TaskBulkIsland
    selectedIds={['a', 'b']}
    selectedTasks={[task('a', 't1'), task('b', 't1')]}
    onClear={vi.fn()}
  />
);

describe('островок массовых действий задач (#1445)', () => {
  it('задачи одного типа: кнопка «Статус» есть', () => {
    render(sameType());
    expect(screen.getByText(ui.tasks.bulkStage)).toBeTruthy();
    expect(screen.getByText(ui.tasks.bulkPriority)).toBeTruthy();
  });

  it('задачи разных типов: кнопки «Статус» нет, остальные действия на месте', () => {
    render(
      <TaskBulkIsland
        selectedIds={['a', 'b']}
        selectedTasks={[task('a', 't1'), task('b', 't2')]}
        onClear={vi.fn()}
      />,
    );
    expect(screen.queryByText(ui.tasks.bulkStage)).toBeNull();
    expect(screen.getByText(ui.tasks.bulkAssignee)).toBeTruthy();
    expect(screen.getByText(ui.tasks.bulkDeadline)).toBeTruthy();
    expect(screen.getByText(ui.tasks.bulkPriority)).toBeTruthy();
  });

  it('выбор приоритета запускает массовую смену приоритета', () => {
    render(sameType());
    openMenu(ui.tasks.bulkPriority);
    fireEvent.click(screen.getByRole('menuitem', { name: ui.tasks.priority.high }));
    expect(mutate).toHaveBeenCalledWith({
      taskIds: ['a', 'b'],
      action: { kind: 'set_priority', priority: 'high' },
    });
  });

  it('выбор статуса запускает массовый переход в стадию', () => {
    render(sameType());
    openMenu(ui.tasks.bulkStage);
    fireEvent.click(screen.getByRole('menuitem', { name: 'В работе' }));
    expect(mutate).toHaveBeenCalledWith({
      taskIds: ['a', 'b'],
      action: { kind: 'move_to_stage', stageId: 'stage-1' },
    });
  });
});
