// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const projects = vi.hoisted(() => ({
  available: true,
  lastQueryOpts: null as Record<string, unknown> | null,
  list: [
    {
      id: 'p-1',
      name: 'Тендер УП',
      code: '2026-1',
      color: 'blue',
      archivedAt: null,
      type: { id: 'pt-contract' },
    },
    {
      id: 'p-2',
      name: 'Офис',
      code: '2026-2',
      color: 'green',
      archivedAt: null,
      type: { id: 'pt-topic' },
    },
    {
      id: 'p-3',
      name: 'Переработки',
      code: null,
      color: 'blue',
      archivedAt: null,
      type: { id: 'pt-overtime' },
    },
  ],
}));

vi.mock('../../api/projects-available.js', () => ({
  projectsAvailable: () => projects.available,
}));
vi.mock('../../api/projects-list.js', () => ({
  useProjectsList: (opts?: Record<string, unknown>) => {
    projects.lastQueryOpts = opts ?? null;
    return { data: { items: projects.list } };
  },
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

  it('пробрасывает settings.filterTree в серверный запрос списка проектов (#1749)', () => {
    const filterTree = {
      kind: 'group' as const,
      logic: 'and' as const,
      items: [{ kind: 'rule' as const, field: 'archived', op: 'eq' as const, value: false }],
    };
    const filteredDefinition = {
      ...definition,
      settings: { filterTree },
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
    // До открытия поповера без выбранного значения справочник не загружается (лениво).
    expect(projects.lastQueryOpts).toMatchObject({ enabled: false, filterTree });
    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    expect(projects.lastQueryOpts).toMatchObject({ enabled: true, filterTree });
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

  it('поиск проекта поддерживает автосмену раскладки клавиатуры (#1807)', () => {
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
    // 'jab' в QWERTY = 'офи' в ЙЦУКЕН.
    fireEvent.change(screen.getByLabelText(ui.common.search), {
      target: { value: 'jab' },
    });
    expect(screen.getByText('Офис')).toBeTruthy();
    expect(screen.queryByText('Тендер УП')).toBeNull();
  });

  it('одиночный пикер проекта позволяет очистить выбранное значение (#1919)', () => {
    const onCommit = vi.fn();
    render(
      <ProjectEditor
        definition={definition}
        value="p-1"
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Проект' }));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onCommit).toHaveBeenCalledWith(null, []);
  });
});
