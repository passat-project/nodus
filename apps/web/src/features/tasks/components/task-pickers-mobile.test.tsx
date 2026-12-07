// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

vi.mock('../../../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => true,
}));
vi.mock('../../../shared/api/process-types-api.js', () => ({
  useAliveProcessTypes: () => ({
    data: [{ id: 'pt-1', name: 'Согласование', icon: 'check', color: 'info' }],
  }),
}));
vi.mock('../../../shared/workflow/process-type-icon.js', () => ({
  ProcessTypeGlyph: () => <span data-testid="glyph" />,
}));

import { TaskModeSwitch } from './task-mode-switch.js';
import { TaskTypePicker } from './task-type-picker.js';

/** Тесты мобильных Bottom Sheets для выбора типа и роли задач (#1283). */
describe('Мобильные шторки TaskTypePicker и TaskModeSwitch', () => {
  afterEach(cleanup);

  it('TaskTypePicker на телефоне открывает AdaptiveSheet снизу и выбирает тип', () => {
    const onChange = vi.fn();
    render(
      <TaskTypePicker
        value={undefined}
        onChange={onChange}
        totalCount={5}
        countsByType={{ 'pt-1': 2 }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.tasks.allTypes) }));
    expect(screen.getByText(ui.mobile.sheet.taskTypeTitle)).toBeTruthy();

    fireEvent.click(screen.getByRole('option', { name: /Согласование/ }));
    expect(onChange).toHaveBeenCalledWith('pt-1');
  });

  it('TaskModeSwitch на телефоне открывает AdaptiveSheet снизу и переключает роль', () => {
    const onChangeMode = vi.fn();
    const onChangeRole = vi.fn();
    render(
      <TaskModeSwitch
        mode="all_mine"
        role={undefined}
        onChangeMode={onChangeMode}
        onChangeRole={onChangeRole}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: new RegExp(ui.tasks.modeAllMine) }));
    expect(screen.getByText(ui.mobile.sheet.taskRoleTitle)).toBeTruthy();

    fireEvent.click(screen.getByRole('option', { name: ui.tasks.myRoles.assignee }));
    expect(onChangeMode).toHaveBeenCalledWith('all_mine');
    expect(onChangeRole).toHaveBeenCalledWith('assignee');
  });
});
