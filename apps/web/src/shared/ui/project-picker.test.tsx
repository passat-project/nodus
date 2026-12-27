// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission, ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

const projects = vi.hoisted(() => ({
  list: [
    {
      id: 'p-1',
      name: 'Тендер УП',
      code: '2026-1',
      color: 'blue',
      type: { id: 'pt-1', name: 'Договор' },
    },
    { id: 'p-2', name: 'Офис', code: '2026-2', color: 'green', type: { id: 'pt-2', name: 'Тема' } },
  ],
  create: vi.fn(),
}));

vi.mock('../api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: projects.list } }),
}));
vi.mock('../projects/project-create-store.js', () => ({
  openProjectCreate: projects.create,
}));

import { ProjectPicker } from './project-picker.js';

beforeEach(() => {
  useAuthStore.setState({
    user: { id: 'u1', permissions: [Permission.PROJECT_CREATE] } as never,
  });
});

afterEach(() => {
  cleanup();
  projects.create.mockReset();
  useAuthStore.setState({ user: null });
});

/** Пикер проекта (#1195): поиск, выбор и футер «Создать проект» в единой
 *  оболочке — ширина списка задаётся оболочкой, не компонентом. */
describe('ProjectPicker (#1195)', () => {
  it('поиск фильтрует, выбор отдаёт проект, футер открывает создание', () => {
    const onChange = vi.fn();
    render(<ProjectPicker value={undefined} onChange={onChange} ariaLabel="Проект" />);

    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    fireEvent.change(screen.getByLabelText(ui.common.search), { target: { value: 'Офис' } });
    expect(screen.queryByText('Тендер УП')).toBeNull();

    fireEvent.click(screen.getByRole('option', { name: /Офис/ }));
    expect(onChange).toHaveBeenCalledWith('p-2');

    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    fireEvent.click(screen.getByRole('button', { name: ui.projects.createProject }));
    expect(projects.create).toHaveBeenCalledOnce();
  });

  it('в форме список шириной по полю, не 22rem', () => {
    render(<ProjectPicker value={undefined} onChange={vi.fn()} ariaLabel="Проект" width="field" />);
    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    const panel = document.querySelector('[data-slot="popover-content"]');
    expect(panel?.className).toContain('w-(--radix-popover-trigger-width)');
    expect(panel?.className).not.toContain('w-[22rem]');
  });

  it('исключает из списка проекты запрещённых типов (`excludedProjectTypeIds`, #1390)', () => {
    render(
      <ProjectPicker
        value="p-1"
        onChange={vi.fn()}
        ariaLabel="Проект"
        excludedProjectTypeIds={['pt-1']}
      />,
    );
    // Уже выбранное значение в кнопке сохраняется, но в выпадающем списке остаются только разрешённые типы.
    expect(screen.getByRole('button', { name: 'Проект' }).textContent).toContain('Тендер УП');
    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    expect(screen.queryByRole('option', { name: /Тендер УП/ })).toBeNull();
    expect(screen.getByRole('option', { name: /Офис/ })).toBeTruthy();
  });

  it('без права `project.create` скрывает кнопку «Создать проект» в футере (I8, #1920)', () => {
    useAuthStore.setState({
      user: { id: 'u-emp', permissions: [] } as never,
    });
    render(<ProjectPicker value={undefined} onChange={vi.fn()} ariaLabel="Проект" />);
    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    expect(screen.queryByRole('button', { name: ui.projects.createProject })).toBeNull();
  });
});
