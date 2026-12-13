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
    { id: 'opt-1', name: 'АР — Архитектурные решения', isActive: true },
    { id: 'opt-2', name: 'КЖ — Конструкции железобетонные', isActive: true },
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
import { FolderNodeField } from './composition-node-control.js';
import { ProjectCompositionField } from './project-composition-field.js';

const c = ui.projectScheme.forms.composition;
const K1 = '00000000-0000-4000-8000-000000000001';
const K2 = '00000000-0000-4000-8000-000000000002';
const CF_REQ = '11111111-1111-4111-8111-111111111111';
const CF_LIST = '22222222-2222-4222-8222-222222222222';
const EMPTY_NODES: ProjectNode[] = [];

/** Оборачивает компонент в QueryClientProvider с сохранением wrapper при rerender. */
function renderWithQuery(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return render(node, { wrapper: Wrapper });
}

/** Создаёт узел дерева папок для тестов. */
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
  return {
    id,
    number: 1,
    type,
    name,
    dictionary: dictCode ? { id: 'd1', code: dictCode, name: 'С', isSystem: false } : null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [K1],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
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

afterEach(() => {
  cleanup();
  apiSpy.mockReset();
  kindsState.items = [];
  defsState.items = [];
});

describe('Модульные секции структуры проекта и FolderNodeField (#468)', () => {
  it('section=select без дерева показывает подсказку, section=works управляет стартовыми работами', async () => {
    const onChange = vi.fn();
    const { rerender } = renderWithQuery(
      <ProjectCompositionField
        section="select"
        folderTree={null}
        existingNodes={EMPTY_NODES}
        onChange={onChange}
      />,
    );
    expect(screen.getByText(c.noTreeHint)).toBeTruthy();

    apiSpy.mockResolvedValue({ items: [WORK_ITEM] });
    rerender(
      <ProjectCompositionField
        section="works"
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

  it('section=select обрабатывает checkbox (Switch), rows с обязательными полями и list_values, section=preview показывает дерево', async () => {
    kindsState.items = [makeKind(K1, 'Объект', CF_REQ), makeKind(K2, 'Комплект')];
    defsState.items = [makeDef(CF_REQ, 'text', 'Шифр'), makeDef(CF_LIST, 'enum', 'Марка', 'marks')];
    const tree: FolderTreeNode[] = [
      makeNode('n-always', 'Общие', 'always', { sortOrder: 0 }),
      makeNode('n-check', 'Изыскания', 'checkbox', { sortOrder: 1 }),
      makeNode('n-sub', 'Подраздел', 'rows', { sortOrder: 0, parentId: 'n-check', kindId: K2 }),
      makeNode('n-rows', 'Корпуса', 'rows', { sortOrder: 2 }),
      makeNode('n-list', 'Марки', 'list_values', { sortOrder: 3, listFieldId: CF_LIST }),
    ];

    const { rerender } = renderWithQuery(
      <ProjectCompositionField
        section="select"
        folderTree={tree}
        existingNodes={EMPTY_NODES}
        onChange={vi.fn()}
      />,
    );

    // Пока родитель-галочка выключен — дочернее поле приглушено и показывает подсказку.
    expect(screen.getByText('Включите «Изыскания»')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.queryByText('Включите «Изыскания»')).toBeNull();

    // Проверка обязательного атрибута в rows (второй инпут после компактного тег-инпута «Подраздел»).
    fireEvent.click(screen.getByRole('button', { name: c.addRow }));
    const inputs = screen.getAllByPlaceholderText(c.rowNamePlaceholder);
    fireEvent.change(inputs[inputs.length - 1]!, {
      target: { value: 'Корпус 1' },
    });
    await waitFor(() => expect(screen.getByText(c.missingRowFieldsHint)).toBeTruthy());
    fireEvent.click(screen.getByText(`fill-${CF_REQ}`));
    await waitFor(() => expect(screen.queryByText(c.missingRowFieldsHint)).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: c.selectAll }));

    // Переключаемся на самостоятельную секцию предпросмотра дерева.
    rerender(
      <ProjectCompositionField
        section="preview"
        folderTree={tree}
        existingNodes={EMPTY_NODES}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Общие')).toBeTruthy();
    expect(screen.getByText('Корпус 1')).toBeTruthy();
  });

  it('FolderNodeField поддерживает все 3 вида list_values: chips, short_chips и select', () => {
    const defs = [makeDef(CF_LIST, 'enum', 'Марка', 'marks')];
    const node = makeNode('n-list', 'Марки', 'list_values', { listFieldId: CF_LIST });
    const sel = initCompositionSelection([node]);
    const onChange = vi.fn();

    const { rerender } = renderWithQuery(
      <FolderNodeField
        node={node}
        folderTree={[node]}
        kind={makeKind(K2, 'Комплект')}
        nodeFieldDefs={defs}
        selection={sel}
        display="chips"
        disabled={false}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'АР — Архитектурные решения' })).toBeTruthy();

    rerender(
      <FolderNodeField
        node={node}
        folderTree={[node]}
        kind={makeKind(K2, 'Комплект')}
        nodeFieldDefs={defs}
        selection={sel}
        display="short_chips"
        disabled={false}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'АР' })).toBeTruthy();

    rerender(
      <FolderNodeField
        node={node}
        folderTree={[node]}
        kind={makeKind(K2, 'Комплект')}
        nodeFieldDefs={defs}
        selection={{ ...sel, listValues: { 'n-list': ['opt-1'] } }}
        display="select"
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: c.selectOptionsCount.replace('{count}', '1') }),
    );
    const search = screen.getByPlaceholderText(c.selectOptionsSearchPlaceholder);
    fireEvent.change(search, { target: { value: 'КЖ' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /КЖ/ }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ listValues: { 'n-list': ['opt-1', 'opt-2'] } }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: `${c.previewRemoveFolder}: АР — Архитектурные решения` }),
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ listValues: { 'n-list': [] } }),
    );
  });
});
