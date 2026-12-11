// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { TaskBulkIsland } from './task-bulk-island.js';

// Сеть и сложные пикеры не нужны: проверяется состав кнопок островка.
vi.mock('../api/task-edit-api.js', () => ({
  useBulkTasks: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../../shared/api/task-stages.js', () => ({ useTaskStages: () => ({ data: [] }) }));
vi.mock('../../../shared/ui/people-picker.js', () => ({
  PeoplePicker: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../shared/ui/date-time-picker.js', () => ({
  DateTimePicker: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

afterEach(cleanup);

/** Минимальный снимок строки журнала: островку нужен только тип задачи. */
const task = (id: string, typeId: string) =>
  ({ id, type: { id: typeId, name: typeId } }) as unknown as TaskListItem;

describe('островок массовых действий задач (#1445)', () => {
  it('задачи одного типа: кнопка «Статус» есть', () => {
    render(
      <TaskBulkIsland
        selectedIds={['a', 'b']}
        selectedTasks={[task('a', 't1'), task('b', 't1')]}
        onClear={vi.fn()}
      />,
    );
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
});
