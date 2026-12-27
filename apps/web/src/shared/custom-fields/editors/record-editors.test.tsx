// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const projects = vi.hoisted(() => ({
  available: true,
  list: [
    { id: 'p-1', name: 'Тендер УП', code: '2026-1' },
    { id: 'p-2', name: 'Второй проект', code: '2026-2' },
  ],
  nodes: [{ id: 'n-1', name: 'Папка 1' }],
  filteredFolders: [{ id: 'n-filtered', name: 'Комплект АР' }],
}));

vi.mock('../../api/projects-available.js', () => ({
  projectsAvailable: () => projects.available,
}));
vi.mock('../../api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: projects.list }, isError: false, refetch: vi.fn() }),
}));
vi.mock('../../api/project-structure.js', () => ({
  useProjectStructure: (projectId: string | null) => ({
    data: projectId ? { nodes: projects.nodes } : undefined,
    isError: false,
    refetch: vi.fn(),
  }),
  useFilteredProjectFolders: (projectId: string | null, filterTree: unknown) => ({
    data: projectId && filterTree ? { items: projects.filteredFolders } : undefined,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock('../../api/tasks-search.js', () => ({
  useTasksSearch: () => ({
    data: { items: [{ id: 't-1', title: 'Задача', number: 42 }] },
    isError: false,
    refetch: vi.fn(),
  }),
}));

import { NodeEditor, TaskEditor } from './record-editors.js';

/**
 * Пикер ссылки «Папка» (#631, Р5; блокер #646): двухшаговый выбор
 * «проект → узел». Клик по проекту НЕ коммитит projectId как значение
 * папки — иначе сервер отвечает not_found и тип «Папка» нельзя поставить
 * нигде в интерфейсе.
 */
const definition = {
  id: 'f-node',
  number: 1,
  type: 'node',
  name: 'Папка',
  hint: null,
  settings: {},
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  companyValue: null,
  companyRefs: [],
  reportIndexed: false,
  isCompany: false,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    resourceTypeIds: [],
    employeeCard: false,
  },
  sortOrder: 0,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
} as CustomFieldDefinition;

function renderEditor(onCommit = vi.fn()) {
  render(
    <NodeEditor
      definition={definition}
      value={undefined}
      refs={[]}
      disabled={false}
      variant="form"
      onCommit={onCommit}
    />,
  );
  return onCommit;
}

describe('NodeEditor (#631, Р5)', () => {
  afterEach(() => {
    cleanup();
    projects.available = true;
  });

  it('проект → узел: проект открывает структуру, значение коммитит узел', async () => {
    const onCommit = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Папка' }));
    fireEvent.click(await screen.findByText('Тендер УП'));
    // Клик по проекту — шаг навигации, а не значение ссылки.
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByText('Папка 1'));
    expect(onCommit).toHaveBeenCalledWith('n-1', [
      expect.objectContaining({ kind: 'node', id: 'n-1', name: 'Папка 1' }),
    ]);
  });

  it('модуль проектов выключен — редактор недоступен, значение не теряется', () => {
    projects.available = false;
    const onCommit = renderEditor();
    const trigger = screen.getByRole('button', { name: 'Папка' });
    expect(trigger).toHaveProperty('disabled', true);
    fireEvent.click(trigger);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('после выбора узла следующий показ начинается с шага «проект» (#843)', async () => {
    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Папка' }));
    fireEvent.click(await screen.findByText('Тендер УП'));
    fireEvent.click(await screen.findByText('Папка 1'));

    fireEvent.click(screen.getByRole('button', { name: 'Папка' }));
    expect(await screen.findByText('Тендер УП')).toBeTruthy();
    expect(screen.queryByText('Папка 1')).toBeNull();
  });

  it('filterTree: фильтрует проекты на 1-м шаге и запрашивает папки через useFilteredProjectFolders (#1749)', async () => {
    const onCommit = vi.fn();
    render(
      <NodeEditor
        definition={{
          ...definition,
          settings: {
            filterTree: {
              kind: 'group',
              logic: 'and',
              items: [{ kind: 'rule', field: 'project', op: 'eq', value: 'p-1' }],
            },
          },
        }}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Папка' }));
    expect(await screen.findByText('Тендер УП')).toBeTruthy();
    expect(screen.queryByText('Второй проект')).toBeNull();
    fireEvent.click(screen.getByText('Тендер УП'));
    fireEvent.click(await screen.findByText('Комплект АР'));
    expect(onCommit).toHaveBeenCalledWith('n-filtered', [
      expect.objectContaining({ kind: 'node', id: 'n-filtered', name: 'Комплект АР' }),
    ]);
  });
});

describe('TaskEditor (#631)', () => {
  afterEach(cleanup);

  it('серверный поиск отдаёт задачу и коммитит ссылку', async () => {
    const onCommit = vi.fn();
    render(
      <TaskEditor
        definition={{ ...definition, id: 'f-task', type: 'task', name: 'Задача' }}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Задача' }));
    fireEvent.click(await screen.findByRole('option', { name: /Задача/ }));
    expect(onCommit).toHaveBeenCalledWith('t-1', [
      expect.objectContaining({ kind: 'task', id: 't-1', name: 'Задача' }),
    ]);
  });

  it('одиночные редакторы ссылок (задача/папка) позволяют очистить выбранное значение (#1919)', () => {
    const onCommit = vi.fn();
    render(
      <TaskEditor
        definition={{ ...definition, id: 'f-task', type: 'task', name: 'Задача' }}
        value="t-1"
        refs={[{ kind: 'task', id: 't-1', name: 'Задача', avatarUrl: null, archived: false }]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Задача' }));
    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }));
    expect(onCommit).toHaveBeenCalledWith(null, []);
  });
});
