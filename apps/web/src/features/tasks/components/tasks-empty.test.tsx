// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { DateTimePicker } from '../../../shared/ui/date-time-picker.js';
import { TasksEmpty } from './tasks-empty.js';

afterEach(cleanup);

/** Unit-тесты пустого состояния задач и массового снятия срока (#1970). */
describe('TasksEmpty и массовый DateTimePicker (#1970)', () => {
  it('TasksEmpty при filtered=true показывает «Ничего не найдено» и рабочую кнопку «Сбросить фильтры»', () => {
    const onReset = vi.fn();
    render(<TasksEmpty filtered onResetFilters={onReset} onCreate={vi.fn()} />);

    expect(screen.getByText(ui.filters.notFound)).toBeTruthy();
    expect(screen.queryByText(ui.tasks.boardEmptyTitle)).toBeNull();
    const resetBtn = screen.getByRole('button', { name: ui.tasks.resetFilters });
    fireEvent.click(resetBtn);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('TasksEmpty без filtered показывает онбординг «Здесь появятся ваши задачи» и кнопку создания', () => {
    const onCreate = vi.fn();
    render(<TasksEmpty mode="all_mine" onCreate={onCreate} />);

    expect(screen.getByText(ui.tasks.boardEmptyTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.createTask }));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('DateTimePicker с alwaysShowClear рендерит кнопку «Убрать срок» при value=null и передаёт null в onChange', () => {
    const onChange = vi.fn();
    render(
      <DateTimePicker
        value={null}
        onChange={onChange}
        ariaLabel={ui.tasks.bulkDeadline}
        clearLabel={ui.tasks.removeDeadline}
        alwaysShowClear
      >
        <button type="button">{ui.tasks.bulkDeadline}</button>
      </DateTimePicker>,
    );

    fireEvent.click(screen.getByRole('button', { name: ui.tasks.bulkDeadline }));
    const clearBtn = screen.getByRole('button', { name: ui.tasks.removeDeadline });
    expect(clearBtn).toBeTruthy();
    fireEvent.click(clearBtn);
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
