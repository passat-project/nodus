// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, FolderTreeNode, NodeKind } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const dictItems = vi.hoisted(() => [
  { id: 'opt-1', name: 'АР', isActive: true },
  { id: 'opt-2', name: 'КЖ', isActive: true },
  { id: 'opt-arch', name: 'Архив', isActive: false },
]);

vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: dictItems }),
}));
vi.mock('@nodus/ui/components/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    children: ReactNode;
  }) => (
    <select aria-label="extra-option" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" disabled>
        —
      </option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

import { CompositionPreviewStep } from './composition-preview-step.js';

const c = ui.projectScheme.forms.composition;
const K1 = '00000000-0000-4000-8000-000000000001';
const K2 = '00000000-0000-4000-8000-000000000002';
const CF_LIST = '22222222-2222-4222-8222-222222222222';

/** Создаёт узел дерева папок для тестов предпросмотра. */
function makeNode(overrides: Partial<FolderTreeNode> & { id: string }): FolderTreeNode {
  return {
    parentId: null,
    kindId: K1,
    name: overrides.id,
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 0,
    ...overrides,
  };
}

/** Создаёт определение списочного атрибута папки. */
function makeListDef(): CustomFieldDefinition {
  return {
    id: CF_LIST,
    number: 1,
    type: 'enum',
    name: 'Марка',
    hint: null,
    settings: {},
    dictionary: { id: 'd1', code: 'marks', name: 'Справ', isSystem: false },
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [K1],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

afterEach(cleanup);

describe('CompositionPreviewStep (#468)', () => {
  it('показывает пустое состояние, удаляет и точечно добавляет обычные и list_values папки', () => {
    const kindsById = new Map<string, NodeKind>([
      [
        K1,
        {
          id: K1,
          name: 'Объект',
          icon: 'folder',
          color: 'blue',
          archivedAt: null,
        } as unknown as NodeKind,
      ],
      [
        K2,
        {
          id: K2,
          name: 'Марка',
          icon: 'fileText',
          color: 'green',
          archivedAt: null,
        } as unknown as NodeKind,
      ],
    ]);
    const tree: FolderTreeNode[] = [
      makeNode({ id: 'root', name: 'Объект', mode: 'checkbox', sortOrder: 0 }),
      makeNode({
        id: 'sub-row',
        parentId: 'root',
        kindId: K1,
        name: 'Подузел',
        mode: 'rows',
        sortOrder: 0,
      }),
      makeNode({
        id: 'sub-list',
        parentId: 'root',
        kindId: K2,
        name: 'Марка',
        mode: 'list_values',
        listFieldId: CF_LIST,
        allowedOptionIds: ['opt-1'],
        sortOrder: 1,
      }),
    ];
    const onRemove = vi.fn();
    const onAddExtra = vi.fn();
    const defs = [makeListDef()];

    const { rerender } = render(
      <CompositionPreviewStep
        folderTree={tree}
        kindsById={kindsById}
        nodeFieldDefs={defs}
        preview={[]}
        disabled={false}
        onRemove={onRemove}
        onAddExtra={onAddExtra}
      />,
    );
    expect(screen.getByText(c.previewEmpty)).toBeTruthy();

    rerender(
      <CompositionPreviewStep
        folderTree={tree}
        kindsById={kindsById}
        nodeFieldDefs={defs}
        preview={[
          {
            tempId: 't-root',
            parentTempId: null,
            parentNodeId: null,
            treeNodeId: 'root',
            kindId: K1,
            name: 'Существующий',
            optionId: null,
            customFields: {},
            depth: 0,
            alreadyExists: true,
            existingNodeId: 'db-1',
            isAlways: false,
          },
          {
            tempId: 't-new',
            parentTempId: null,
            parentNodeId: 'db-1',
            treeNodeId: 'sub-row',
            kindId: K1,
            name: 'Новый узел',
            optionId: null,
            customFields: {},
            depth: 1,
            alreadyExists: false,
            existingNodeId: null,
            isAlways: false,
          },
        ]}
        disabled={false}
        onRemove={onRemove}
        onAddExtra={onAddExtra}
      />,
    );
    expect(screen.getByText(c.previewAlreadyExists)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `${c.previewRemoveFolder}: Новый узел` }));
    expect(onRemove).toHaveBeenCalledWith('t-new');

    fireEvent.click(screen.getByRole('button', { name: `${c.previewAddFolder}: Существующий` }));
    const input = screen.getByPlaceholderText(c.rowNamePlaceholder);
    fireEvent.change(input, { target: { value: 'Своя ветка' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAddExtra).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Своя ветка', parentNodeId: 'db-1', optionId: null }),
    );

    fireEvent.click(screen.getByRole('button', { name: `${c.previewAddFolder}: Существующий` }));
    fireEvent.click(screen.getByRole('button', { name: 'Марка' }));
    fireEvent.change(screen.getByLabelText('extra-option'), { target: { value: 'opt-1' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.add }));
    expect(onAddExtra).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'АР',
        optionId: 'opt-1',
        customFields: { [CF_LIST]: 'opt-1' },
      }),
    );
  });

  it('поддерживает добавление в корень и кнопку «Сбросить правки» при наличии ручных изменений', () => {
    const kindsById = new Map<string, NodeKind>([
      [K1, { id: K1, name: 'Стадия', icon: 'folder', color: 'blue', archivedAt: null } as NodeKind],
    ]);
    const tree: FolderTreeNode[] = [makeNode({ id: 'root', name: 'Стадия', mode: 'rows' })];
    const onAddExtra = vi.fn();
    const onResetOverrides = vi.fn();

    render(
      <CompositionPreviewStep
        folderTree={tree}
        kindsById={kindsById}
        preview={[]}
        disabled={false}
        hasOverrides
        onRemove={vi.fn()}
        onAddExtra={onAddExtra}
        onResetOverrides={onResetOverrides}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: c.previewResetOverrides }));
    expect(onResetOverrides).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: c.previewAddRoot }));
    const input = screen.getByPlaceholderText(c.rowNamePlaceholder);
    fireEvent.change(input, { target: { value: 'Отдельная стадия' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAddExtra).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Отдельная стадия', parentTempId: null, parentNodeId: null }),
    );
  });
});
