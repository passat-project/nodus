// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { TaskModeSwitch } from './task-mode-switch.js';

/**
 * Единый переключатель режимов раздела «Задачи» (#438):
 * переключение `my_actions` / `all_mine` / `all` и раскрытие меню ролей для `all_mine`.
 */

afterEach(cleanup);

/** Открывает выпадающее меню ролей у кнопки «Все мои» в jsdom. */
async function openRolesMenu() {
  const trigger = screen.getByRole('button', { name: ui.tasks.roleLabel });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return screen.findByRole('menu');
}

describe('TaskModeSwitch (#438)', () => {
  it('переключает двойной тумблер my_actions / all_mine и снимает выделение в режиме all', () => {
    const onChangeMode = vi.fn();
    const onChangeRole = vi.fn();

    const { rerender } = render(
      <TaskModeSwitch mode="my_actions" onChangeMode={onChangeMode} onChangeRole={onChangeRole} />,
    );

    const myActionsRadio = screen.getByRole('radio', { name: ui.tasks.modeMyActions });
    const allMineRadio = screen.getByRole('radio', { name: ui.tasks.modeAllMine });
    // Третьей кнопки «Все задачи» в верхнем переключателе больше нет.
    expect(screen.queryByRole('radio', { name: ui.tasks.modeAll })).toBeNull();

    expect(myActionsRadio.getAttribute('aria-checked')).toBe('true');
    expect(allMineRadio.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(allMineRadio);
    expect(onChangeMode).toHaveBeenCalledWith('all_mine');

    // Когда активен фильтр «Все доступные» (`mode='all'`), обе кнопки неактивны.
    rerender(<TaskModeSwitch mode="all" onChangeMode={onChangeMode} onChangeRole={onChangeRole} />);
    expect(myActionsRadio.getAttribute('aria-checked')).toBe('false');
    expect(allMineRadio.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(myActionsRadio);
    expect(onChangeMode).toHaveBeenCalledWith('my_actions');
  });

  it('раскрывает меню ролей у «Все мои» и выбирает роль assignee / creator', async () => {
    const onChangeMode = vi.fn();
    const onChangeRole = vi.fn();

    render(
      <TaskModeSwitch mode="my_actions" onChangeMode={onChangeMode} onChangeRole={onChangeRole} />,
    );

    const menu = await openRolesMenu();
    fireEvent.click(within(menu).getByRole('menuitem', { name: ui.tasks.myRoles.assignee }));

    expect(onChangeMode).toHaveBeenCalledWith('all_mine');
    expect(onChangeRole).toHaveBeenCalledWith('assignee');

    const menuSecond = await openRolesMenu();
    fireEvent.click(within(menuSecond).getByRole('menuitem', { name: ui.tasks.myRoles.creator }));

    expect(onChangeMode).toHaveBeenLastCalledWith('all_mine');
    expect(onChangeRole).toHaveBeenLastCalledWith('creator');
  });

  it('показывает выбранную роль в подписи кнопки «Все мои»', () => {
    render(
      <TaskModeSwitch
        mode="all_mine"
        role="assignee"
        onChangeMode={vi.fn()}
        onChangeRole={vi.fn()}
      />,
    );

    const expectedLabel = `${ui.tasks.modeAllMine} · ${ui.tasks.myRoles.assignee}`;
    const radio = screen.getByRole('radio', { name: expectedLabel });
    expect(radio.getAttribute('aria-checked')).toBe('true');
  });
});
