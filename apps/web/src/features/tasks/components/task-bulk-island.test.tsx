// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem, TaskStageWithCount } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { TaskBulkIsland, evaluateBulkStageOption } from './task-bulk-island.js';

// Сеть и сложные пикеры не нужны: проверяется состав кнопок и запуск действий.
const { mutate, stagesRef, datePickerProps } = vi.hoisted(() => ({
  mutate: vi.fn(),
  stagesRef: {
    current: [{ id: 'stage-1', name: 'В работе', color: 'info' }] as Partial<TaskStageWithCount>[],
  },
  datePickerProps: { current: null as Record<string, unknown> | null },
}));
vi.mock('../api/task-edit-api.js', () => ({
  useBulkTasks: () => ({ mutate, isPending: false }),
}));
vi.mock('../../../shared/api/task-stages.js', () => ({
  useTaskStages: () => ({ data: stagesRef.current }),
}));
vi.mock('../../../shared/ui/people-picker.js', () => ({
  PeoplePicker: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../shared/ui/date-time-picker.js', () => ({
  DateTimePicker: ({ children, ...rest }: { children: ReactNode } & Record<string, unknown>) => {
    datePickerProps.current = rest;
    return <>{children}</>;
  },
}));

afterEach(() => {
  cleanup();
  mutate.mockClear();
  stagesRef.current = [{ id: 'stage-1', name: 'В работе', color: 'info' }];
  datePickerProps.current = null;
});

/** Минимальный снимок строки журнала: тип и опциональная текущая стадия задачи. */
const task = (id: string, typeId: string, stageId = 'stage-new') =>
  ({
    id,
    type: { id: typeId, name: typeId },
    stage: { id: stageId, name: stageId },
  }) as unknown as TaskListItem;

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

  it('помечает неактивными статусы, требующие обязательной формы, и оставляет доступными прямые переходы (#1970)', () => {
    stagesRef.current = [
      {
        id: 'stage-work',
        name: 'В работе',
        color: 'success',
        bulkDirectFromStageIds: ['stage-new', 'stage-paused'],
        bulkFormOnlyFromStageIds: [],
      },
      {
        id: 'stage-paused',
        name: 'Приостановлена',
        color: 'warning',
        bulkDirectFromStageIds: [],
        bulkFormOnlyFromStageIds: ['stage-work'],
      },
      {
        id: 'stage-postponed',
        name: 'Отложена',
        color: 'neutral',
        bulkDirectFromStageIds: ['stage-paused'],
        bulkFormOnlyFromStageIds: [],
      },
    ];
    render(
      <TaskBulkIsland
        selectedIds={['a', 'b']}
        selectedTasks={[task('a', 't1', 'stage-work'), task('b', 't1', 'stage-paused')]}
        onClear={vi.fn()}
      />,
    );
    openMenu(ui.tasks.bulkStage);

    // «Приостановлена» требует форму из «В работе» — неактивна и отмечена пометкой «в карточке».
    const pausedItem = screen.getByRole('menuitem', {
      name: new RegExp(`Приостановлена.*${ui.tasks.bulkStageNeedsFormShort}`),
    });
    expect(pausedItem.getAttribute('aria-disabled')).toBe('true');

    // «Отложена» доступна без формы из «Приостановлена» — клик запускает массовый переход.
    const postponedItem = screen.getByRole('menuitem', { name: 'Отложена' });
    expect(postponedItem.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(postponedItem);
    expect(mutate).toHaveBeenCalledWith({
      taskIds: ['a', 'b'],
      action: { kind: 'move_to_stage', stageId: 'stage-postponed' },
    });

    // Точечная проверка evaluateBulkStageOption для задач, уже находящихся в целевом статусе.
    expect(
      evaluateBulkStageOption(
        { id: 'stage-work', bulkDirectFromStageIds: ['stage-new'], bulkFormOnlyFromStageIds: [] },
        [task('a', 't1', 'stage-work')],
      ),
    ).toMatchObject({ disabled: true, hint: ui.tasks.bulkStageAlreadyHereHint });
  });

  it('передаёт alwaysShowClear в DateTimePicker и очищает срок через deadline: null (#1970)', () => {
    render(sameType());
    expect(datePickerProps.current?.alwaysShowClear).toBe(true);
    expect(datePickerProps.current?.clearLabel).toBe(ui.tasks.removeDeadline);
    (datePickerProps.current?.onChange as (d: Date | null) => void)(null);
    expect(mutate).toHaveBeenCalledWith({
      taskIds: ['a', 'b'],
      action: { kind: 'set_deadline', deadline: null },
    });
  });
});
