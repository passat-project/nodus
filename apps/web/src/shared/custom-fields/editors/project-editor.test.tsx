// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const projects = vi.hoisted(() => ({
  available: true,
  list: [
    { id: 'p-1', name: 'Тендер УП', code: '2026-1', color: 'blue', type: { id: 'pt-contract' } },
    { id: 'p-2', name: 'Офис', code: '2026-2', color: 'green', type: { id: 'pt-topic' } },
    { id: 'p-3', name: 'Переработки', code: null, color: 'blue', type: { id: 'pt-overtime' } },
  ],
}));

vi.mock('../../api/projects-available.js', () => ({
  projectsAvailable: () => projects.available,
}));
vi.mock('../../api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: projects.list } }),
}));

import { ProjectEditor } from './project-editor.js';

const definition = {
  id: 'f-project',
  type: 'project',
  name: 'Проект',
} as CustomFieldDefinition;

afterEach(() => {
  cleanup();
  projects.available = true;
});

/** Пикер проекта (#843): программное закрытие после выбора не идёт через
 *  onOpenChange — поиск не должен переезжать в следующее открытие. */
describe('ProjectEditor: сброс поиска при выборе', () => {
  it('после выбора проекта следующий показ начинается с полного списка', () => {
    render(
      <ProjectEditor
        definition={definition}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    fireEvent.change(screen.getByLabelText(ui.common.search), {
      target: { value: 'Офис' },
    });
    expect(screen.queryByText('Тендер УП')).toBeNull();

    fireEvent.click(screen.getByRole('option', { name: /Офис/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));

    expect((screen.getByLabelText(ui.common.search) as HTMLInputElement).value).toBe('');
    expect(screen.getByText('Тендер УП')).toBeTruthy();
  });

  it('в форме список шириной по полю, не 22rem', () => {
    render(
      <ProjectEditor
        definition={definition}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    const panel = document.querySelector('[data-slot="popover-content"]');
    expect(panel?.className).toContain('w-(--radix-popover-trigger-width)');
    expect(panel?.className).not.toContain('w-[22rem]');
  });

  it('фильтрует проекты по settings.projectTypeIds и скрывает служебные типы (#1616)', () => {
    const filteredDefinition = {
      ...definition,
      settings: { projectTypeIds: ['pt-contract', 'pt-topic'] },
    } as CustomFieldDefinition;
    render(
      <ProjectEditor
        definition={filteredDefinition}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    expect(screen.getByText('Тендер УП')).toBeTruthy();
    expect(screen.getByText('Офис')).toBeTruthy();
    expect(screen.queryByText('Переработки')).toBeNull();
  });

  it('показывает название выбранного проекта из справочника, даже если родитель передал пустой refs=[] (#1616)', () => {
    render(
      <ProjectEditor
        definition={definition}
        value="p-1"
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={vi.fn()}
      />,
    );
    expect(screen.getByText('Тендер УП')).toBeTruthy();
    expect(screen.queryByText(ui.customFields.block.unavailable)).toBeNull();
  });
});
