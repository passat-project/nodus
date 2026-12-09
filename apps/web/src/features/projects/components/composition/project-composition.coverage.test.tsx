// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CustomFieldDefinition,
  FolderTreeNode,
  NodeKind,
  ProjectNode,
  StartWorkPreviewItem,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { apiSpy, kindsState, defsState, dictItems } = vi.hoisted(() => ({
  apiSpy: vi.fn(),
  kindsState: { items: [] as NodeKind[] },
  defsState: { items: [] as CustomFieldDefinition[] },
  dictItems: [
    { id: 'opt-1', name: 'АР', isActive: true },
    { id: 'opt-2', name: 'КЖ', isActive: true },
  ],
}));

vi.mock('../../../../shared/api-client.js', () => ({ api: apiSpy }));
vi.mock('../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: kindsState.items }),
}));
vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: defsState.items }),
}));
vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  dictionariesKeys: { items: (code: string, inc: boolean) => ['dict', code, inc] as const },
  fetchDictionaryItems: async () => dictItems,
  useDictionaryItems: () => ({ data: dictItems }),
}));
vi.mock('../../../../shared/ui/people-field.js', () => ({
  PeopleField: ({ ariaLabel, onToggle }: { ariaLabel: string; onToggle: (id: string) => void }) => (
    <button type="button" aria-label={ariaLabel} onClick={() => onToggle('user-2')}>
      pick
    </button>
  ),
}));
vi.mock('../../../../shared/ui/date-time-picker.js', () => ({
  DateTimePicker: ({ ariaLabel }: { ariaLabel: string }) => (
    <input aria-label={ariaLabel} readOnly />
  ),
}));
vi.mock('../../../../shared/custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    definition,
    onCommit,
  }: {
    definition: CustomFieldDefinition;
    onCommit: (v: unknown) => void;
  }) => (
    <>
      <button type="button" onClick={() => onCommit('Значение')}>
        fill-{definition.id}
      </button>
      <button type="button" onClick={() => onCommit(null)}>
        clear-{definition.id}
      </button>
    </>
  ),
}));

import { initCompositionSelection } from './composition-model.js';
import { ProjectCompositionField } from './project-composition-field.js';

const c = ui.projectScheme.forms.composition;
const K1 = '00000000-0000-4000-8000-000000000001';
const K2 = '00000000-0000-4000-8000-000000000002';
const CF_REQ = '11111111-1111-4111-8111-111111111111';
const CF_LIST = '22222222-2222-4222-8222-222222222222';
const EMPTY_NODES: ProjectNode[] = [];
const ONE_EXISTING_NODE: ProjectNode[] = [{ id: 'e1' } as unknown as ProjectNode];

/** Оборачивает компонент в QueryClientProvider с сохранением wrapper при rerender. */
function renderWithQuery(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return render(node, { wrapper: Wrapper });
}

/** Создаёт узел дерева папок с позиционными параметрами для краткости. */
function makeNode(
  id: string,
  name: string,
  mode: FolderTreeNode['mode'],
  extra: Partial<FolderTreeNode> = {},
): FolderTreeNode {
  return { id, parentId: null, kindId: K1, name, mode, presetFields: {}, sortOrder: 0, ...extra };
}

/** Создаёт определение атрибута папки для тестов. */
function makeDef(id: string, type: CustomFieldDefinition['type'], name: string, dictCode?: string) {
  const bindings = {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [K1],
    registryIds: [],
    employeeCard: false,
  };
  return {
    id,
    number: 1,
    type,
    name,
    dictionary: dictCode ? { id: 'd1', code: dictCode, name: 'С', isSystem: false } : null,
    bindings,
  } as unknown as CustomFieldDefinition;
}

/** Создаёт вид папки для тестов. */
function makeKind(id: string, name: string, reqId?: string): NodeKind {
  return {
    id,
    name,
    icon: 'folder',
    color: 'blue',
    archivedAt: null,
    ...(reqId ? { form: { fields: [{ fieldId: reqId, state: 'required' }] } } : {}),
  } as unknown as NodeKind;
}

const WORK_ITEM = {
  cardId: 'card-1',
  cardName: 'Стартовая работа',
  taskTypeName: 'Работа',
  title: 'Стартовая работа',
  roleName: 'ГИП',
  assigneeRequired: true,
} as unknown as StartWorkPreviewItem;
const renderCustomWorks = (prev: readonly unknown[]) => (
  <div data-testid="custom-works">{prev.length}</div>
);

afterEach(() => {
  cleanup();
  apiSpy.mockReset();
  kindsState.items = [];
  defsState.items = [];
});

describe('ProjectCompositionField и CompositionSelectStep (#468)', () => {
  it('без дерева папок показывает подсказку или сразу вкладку работ при наличии работ проекта', async () => {
    const onChange = vi.fn();
    const { rerender } = renderWithQuery(
      <ProjectCompositionField folderTree={null} existingNodes={EMPTY_NODES} onChange={onChange} />,
    );
    expect(screen.getByText(c.noTreeHint)).toBeTruthy();

    apiSpy.mockResolvedValue({ items: [WORK_ITEM] });
    rerender(
      <ProjectCompositionField
        folderTree={[]}
        existingNodes={EMPTY_NODES}
        worksContext={{ typeId: 'pt-1' }}
        onChange={onChange}
      />,
    );
    await waitFor(() => expect(screen.getByText(c.missingWorkAssigneesHint)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: `${c.worksAssignee}: Стартовая работа` }));
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ workOverrides: [{ cardId: 'card-1', assigneeId: 'user-2' }] }),
        expect.any(Array),
        expect.any(Object),
      ),
    );
  });

  it('управляет выбором always/checkbox/rows/list_values, обязательными полями и переключением вкладок', async () => {
    kindsState.items = [makeKind(K1, 'Объект', CF_REQ), makeKind(K2, 'Комплект')];
    defsState.items = [makeDef(CF_REQ, 'text', 'Шифр'), makeDef(CF_LIST, 'enum', 'Марка', 'marks')];
    const tree: FolderTreeNode[] = [
      makeNode('n-always', 'Общие', 'always', { sortOrder: 0 }),
      makeNode('n-check', 'Изыскания', 'checkbox', { sortOrder: 1 }),
      makeNode('n-child', 'Скрытая ветка', 'always', { sortOrder: 0, parentId: 'n-check' }),
      makeNode('n-rows', 'Корпуса', 'rows', { sortOrder: 2 }),
      makeNode('n-list', 'Марки', 'list_values', { sortOrder: 3, listFieldId: CF_LIST }),
    ];
    renderWithQuery(
      <ProjectCompositionField
        folderTree={tree}
        existingNodes={EMPTY_NODES}
        onChange={vi.fn()}
        renderWorksStep={renderCustomWorks}
      />,
    );

    expect(screen.queryByText('Скрытая ветка')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByText('Скрытая ветка')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: c.addRow }));
    fireEvent.change(screen.getByPlaceholderText(c.rowNamePlaceholder), {
      target: { value: 'Корпус 1' },
    });
    await waitFor(() => expect(screen.getByText(c.missingRowFieldsHint)).toBeTruthy());
    fireEvent.click(screen.getByText(`fill-${CF_REQ}`));
    fireEvent.click(screen.getByText(`clear-${CF_REQ}`));
    fireEvent.click(screen.getByText(`fill-${CF_REQ}`));
    fireEvent.click(screen.getByRole('button', { name: c.previewRemoveFolder }));

    fireEvent.click(screen.getByRole('button', { name: c.selectAll }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(c.tabPreview) }));
    expect(screen.getByText('Общие')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: c.tabWorks }));
    expect(screen.getByTestId('custom-works')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: c.tabSelect }));
    expect(screen.getByText('Скрытая ветка')).toBeTruthy();
  });

  it('управляемый selection, сброс при смене folderTree и условная кнопка стартовых работ', async () => {
    apiSpy.mockResolvedValue({ items: [] });
    const treeA = [makeNode('a1', 'Папка А', 'always')];
    const treeB = [makeNode('b1', 'Папка Б', 'always')];

    const { rerender } = renderWithQuery(
      <ProjectCompositionField
        folderTree={treeA}
        existingNodes={EMPTY_NODES}
        selection={initCompositionSelection(treeA)}
        onSelectionChange={vi.fn()}
        worksContext={{ typeId: 'pt-1' }}
        onChange={vi.fn()}
      />,
    );
    // Когда стартовых работ 0 — пустая кнопка «Исполнители и сроки» не показывается.
    await waitFor(() => expect(apiSpy).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: new RegExp(c.tabWorks) })).toBeNull();

    // При наличии стартовых работ кнопка появляется и открывает список работ.
    apiSpy.mockResolvedValue({ items: [WORK_ITEM] });
    rerender(
      <ProjectCompositionField
        folderTree={treeB}
        existingNodes={ONE_EXISTING_NODE}
        worksContext={{ typeId: 'pt-2' }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Папка Б')).toBeTruthy();
    const worksBtn = await screen.findByRole('button', { name: new RegExp(c.tabWorks) });
    fireEvent.click(worksBtn);
    expect(screen.getByText('Стартовая работа')).toBeTruthy();
  });
});
