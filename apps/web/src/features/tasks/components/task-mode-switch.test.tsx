// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { TaskModeSwitch } from './task-mode-switch.js';

/**
 * Селект роли личных задач раздела «Задачи» (#438):
 * один битриксовый дропдаун «Все мои ▾» (Все мои / Делаю / Поручил / Помогаю / Наблюдаю).
 */

afterEach(cleanup);

/** Открывает выпадающее меню ролей у селекта «Все мои ▾» в jsdom. */
async function openRolesMenu(currentLabel: string = ui.tasks.modeAllMine) {
  const trigger = screen.getByRole('button', {
    name: `${ui.tasks.roleLabel}: ${currentLabel}`,
  });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return screen.findByRole('menu');
}

describe('TaskModeSwitch (#438)', () => {
  it('раскрывает меню ролей и переключает «Все мои» / «Делаю» / «Поручил»', async () => {
    const onChangeMode = vi.fn();
    const onChangeRole = vi.fn();

    render(
      <TaskModeSwitch mode="all_mine" onChangeMode={onChangeMode} onChangeRole={onChangeRole} />,
    );

    const menu = await openRolesMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: ui.tasks.myRoles.assignee }));
    expect(onChangeMode).toHaveBeenCalledWith('all_mine');
    expect(onChangeRole).toHaveBeenCalledWith('assignee');

    const menuSecond = await openRolesMenu();
    fireEvent.click(within(menuSecond).getByRole('menuitem', { name: ui.tasks.myRoles.creator }));
    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');
    expect(onChangeRole).toHaveBeenLastCalledWith('creator');

    const menuThird = await openRolesMenu();
    fireEvent.click(within(menuThird).getByRole('menuitem', { name: ui.tasks.modeAllMine }));
    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');
    expect(onChangeRole).toHaveBeenLastCalledWith(undefined);
  });

  it('показывает выбранную роль на кнопке и приглушается в режиме «Все доступные» (all)', () => {
    const { rerender } = render(
      <TaskModeSwitch
        mode="all_mine"
        role="assignee"
        onChangeMode={vi.fn()}
        onChangeRole={vi.fn()}
      />,
    );

    const expectedLabel = `${ui.tasks.modeAllMine} · ${ui.tasks.myRoles.assignee}`;
    const roleTrigger = screen.getByRole('button', {
      name: `${ui.tasks.roleLabel}: ${expectedLabel}`,
    });
    expect(roleTrigger.textContent).toContain(expectedLabel);

    rerender(
      <TaskModeSwitch mode="all" role="assignee" onChangeMode={vi.fn()} onChangeRole={vi.fn()} />,
    );
    const allTrigger = screen.getByRole('button', {
      name: `${ui.tasks.roleLabel}: ${ui.tasks.modeAllMine}`,
    });
    expect(allTrigger.className).toContain('text-muted-foreground');
  });
});
