// @vitest-environment jsdom
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectFolderTree, ProjectType, ProjectTypeForm } from '@nodus/contracts';

import { useProjectCreatePages } from './project-create-pages.js';
import { initialProjectCreateSelection } from './project-create-structure-renderers.js';
import { ProjectFormGrid } from './project-form-grid.js';

afterEach(cleanup);

/** Проверка страниц, фильтрации дефолтов структуры и отсечения осиротевшего декора в сетке (#468). */
describe('useProjectCreatePages, initialProjectCreateSelection и ProjectFormGrid (#468)', () => {
  const FORM: ProjectTypeForm = {
    windowWidth: 'wide',
    fields: [
      { kind: 'system', key: 'manager' },
      { kind: 'page_break', id: 'dpage001', text: 'Состав' },
      { kind: 'folder_node', treeNodeId: 'stage', width: 'full' },
      { kind: 'heading', id: 'dhead001', text: 'Проектные разделы' },
      { kind: 'page_break', id: 'dpage002', text: 'Структура' },
      { kind: 'folder_tree_preview', id: 'dtree001', hint: 'Проверьте дерево' },
      { kind: 'page_break', id: 'dpage003', text: 'Исполнители' },
      { kind: 'starter_works', id: 'dworks01' },
    ],
  };

  it('скрывает отдельную страницу starter_works при hideEmptyStarterWorksPage=true', () => {
    const { result: shown } = renderHook(() =>
      useProjectCreatePages(FORM, 3, {}, { hideEmptyStarterWorksPage: false }),
    );
    expect(shown.current.pages).toHaveLength(4);
    expect(shown.current.pageHasStarterWorks).toBe(true);
    expect(shown.current.hasStructure).toBe(true);

    const { result: hidden } = renderHook(() =>
      useProjectCreatePages(FORM, 1, {}, { hideEmptyStarterWorksPage: true }),
    );
    expect(hidden.current.pages.map((p) => p.title)).toEqual(['Основное', 'Состав', 'Структура']);
    expect(hidden.current.pageHasFolderNodes).toBe(true);
    expect(hidden.current.pageHasStarterWorks).toBe(false);
  });

  it('initialProjectCreateSelection без folder_tree_preview берёт дефолты только для узлов формы', () => {
    const K1 = '00000000-0000-4000-8000-000000000001';
    const tree: ProjectFolderTree = [
      {
        id: 'stage',
        parentId: null,
        kindId: K1,
        name: 'Стадии',
        mode: 'list_values',
        presetFields: {},
        defaultOptionIds: ['00000000-0000-4000-8000-000000000011'],
        sortOrder: 0,
      },
      {
        id: 'hidden_node',
        parentId: 'stage',
        kindId: K1,
        name: 'Скрытый',
        mode: 'list_values',
        presetFields: {},
        defaultOptionIds: ['00000000-0000-4000-8000-000000000012'],
        sortOrder: 1,
      },
    ];
    const noPreviewForm: ProjectTypeForm = {
      fields: [{ kind: 'folder_node', treeNodeId: 'stage' }],
    };
    const sel = initialProjectCreateSelection(tree, noPreviewForm);
    expect(Object.keys(sel.listValues)).toEqual(['stage']);
  });

  it('ProjectFormGrid отсекает висячий заголовок без полей и показывает hint у folder_tree_preview без label', () => {
    const type = {
      id: 'pt-1',
      name: 'Тип',
      form: FORM,
    } as unknown as ProjectType;
    // Без рендереров структуры (как в ProjectEditDialog) осиротевший заголовок «Проектные разделы» не рендерится.
    const { rerender } = render(
      <ProjectFormGrid
        type={type}
        definitions={[]}
        values={{}}
        refs={[]}
        onChange={() => undefined}
        renderSystem={(key) => (key === 'manager' ? <span>Менеджер</span> : null)}
      />,
    );
    expect(screen.getByText('Менеджер')).toBeTruthy();
    expect(screen.queryByText('Проектные разделы')).toBeNull();

    // Подсказка hint на folder_tree_preview отображается даже если label не задан.
    rerender(
      <ProjectFormGrid
        type={type}
        elements={[{ kind: 'folder_tree_preview', id: 'dtree001', hint: 'Проверьте дерево' }]}
        definitions={[]}
        values={{}}
        refs={[]}
        onChange={() => undefined}
        renderSystem={() => null}
        renderTreePreview={() => <div>Дерево-контрол</div>}
      />,
    );
    expect(screen.getByText('Проверьте дерево')).toBeTruthy();
    expect(screen.getByText('Дерево-контрол')).toBeTruthy();

    // Пояснение `note` в конце страницы без пропущенных полей после него сохраняется,
    // а `note`, после которого был пропущен элемент структуры (как в ProjectEditDialog), отсекается.
    rerender(
      <ProjectFormGrid
        type={type}
        elements={[
          { kind: 'system', key: 'manager' },
          { kind: 'note', id: 'dnote001', text: 'Итоговая памятка' },
        ]}
        definitions={[]}
        values={{}}
        refs={[]}
        onChange={() => undefined}
        renderSystem={(key) => (key === 'manager' ? <span>Менеджер</span> : null)}
      />,
    );
    expect(screen.getByText('Итоговая памятка')).toBeTruthy();

    rerender(
      <ProjectFormGrid
        type={type}
        elements={[
          { kind: 'system', key: 'manager' },
          { kind: 'note', id: 'dnote002', text: 'Пояснение к составу' },
          { kind: 'folder_node', treeNodeId: 'stage' },
        ]}
        definitions={[]}
        values={{}}
        refs={[]}
        onChange={() => undefined}
        renderSystem={(key) => (key === 'manager' ? <span>Менеджер</span> : null)}
      />,
    );
    expect(screen.queryByText('Пояснение к составу')).toBeNull();
  });
});
