// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const projects = vi.hoisted(() => ({
  list: [
    { id: 'p-1', name: 'Тендер УП', code: '2026-1', color: 'blue' },
    { id: 'p-2', name: 'Офис', code: '2026-2', color: 'green' },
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

afterEach(() => {
  cleanup();
  projects.create.mockReset();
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

    fireEvent.click(screen.getByRole('button', { name: /Офис/ }));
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
});
