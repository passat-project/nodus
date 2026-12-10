// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CustomFieldDefinition,
  FolderTreeNode,
  NodeKind,
  ProjectType,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const { mutateSpy, pendingState } = vi.hoisted(() => ({
  mutateSpy: vi.fn(),
  pendingState: { isPending: false },
}));

vi.mock('../../api/project-catalog-mutations.js', () => ({
  useUpdateProjectType: () => ({ mutate: mutateSpy, isPending: pendingState.isPending }),
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [
      { id: '11111111-1111-4111-8111-111111111111', type: 'enum', name: 'Марка' },
      { id: '22222222-2222-4222-8222-222222222222', type: 'text', name: 'Примечание' },
    ] as unknown as CustomFieldDefinition[],
  }),
}));

// Инспектор тестируется отдельно; здесь важно проверить колбэки onPatch/onRemove/onClose и readOnly.
vi.mock('./folder-tree-node-inspector.js', () => ({
  FolderTreeNodeInspector: ({
    node,
    readOnly,
    onPatch,
    onRemove,
    onClose,
  }: {
    node: FolderTreeNode | null;
    readOnly: boolean;
    onPatch: (patch: Partial<FolderTreeNode>) => void;
    onRemove: () => void;
    onClose: () => void;
  }) =>
    node ? (
      <div data-testid="inspector" data-node-id={node.id} data-readonly={String(readOnly)}>
        <button type="button" onClick={() => onPatch({ mode: 'list_values' })}>
          set-invalid-list
        </button>
        <button type="button" onClick={() => onPatch({ name: 'Обновлённая' })}>
          patch-name
        </button>
        <button type="button" onClick={onRemove}>
          remove-node
        </button>
        <button type="button" onClick={onClose}>
          close-inspector
        </button>
      </div>
    ) : null,
}));

import { FolderTreeBuilder } from './folder-tree-builder.js';

const t = ui.projectScheme.tree;
const K1 = '00000000-0000-4000-8000-000000000001';
const K2 = '00000000-0000-4000-8000-000000000002';
const K_ARCH = '00000000-0000-4000-8000-000000000003';

const KINDS: NodeKind[] = [
  {
    id: K1,
    name: 'Объект',
    icon: 'folder',
    color: 'blue',
    archivedAt: null,
  } as unknown as NodeKind,
  {
    id: K2,
    name: 'Комплект',
    icon: 'fileText',
    color: 'green',
    archivedAt: null,
  } as unknown as NodeKind,
  {
    id: K_ARCH,
    name: 'Архивный вид',
    icon: 'folder',
    color: 'slate',
    archivedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as NodeKind,
];

/** Создаёт фикстуру типа проекта с опциональным деревом папок. */
function makeType(id: string, folderTree: FolderTreeNode[] | null): ProjectType {
  return { id, name: 'Договор', folderTree } as unknown as ProjectType;
}

/** Создаёт фикстуру узла дерева папок. */
function makeNode(overrides: Partial<FolderTreeNode> & { id: string }): FolderTreeNode {
  return {
    parentId: null,
    kindId: K1,
    name: 'Узел',
    mode: 'checkbox',
    presetFields: {},
    sortOrder: 0,
    ...overrides,
  };
}

/** Имитирует dataTransfer для HTML5 Drag-and-Drop событий. */
function createDataTransfer(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    effectAllowed: 'all',
    setData: (type: string, val: string) => store.set(type, val),
    getData: (type: string) => store.get(type) ?? '',
  };
}

afterEach(() => {
  cleanup();
  mutateSpy.mockReset();
  pendingState.isPending = false;
});

describe('FolderTreeBuilder (#468)', () => {
  it('в режиме чтения скрывает палитру и кнопки, но открывает инспектор с readOnly=true', () => {
    const node = makeNode({ id: 'n1', name: 'Корпус А' });
    render(
      <TooltipProvider>
        <FolderTreeBuilder type={makeType('pt-1', [node])} kinds={KINDS} canSetup={false} />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: t.treeHelpLabel })).toBeTruthy();
    expect(screen.queryByText(t.saveTree)).toBeNull();
    expect(screen.queryByText(t.paletteTitle)).toBeNull();

    // Drag-over и drop при canSetup=false игнорируются
    const row = screen.getByText('Корпус А').closest('div[style]')!;
    const dt = createDataTransfer({ 'application/x-nodus-kind': K2 });
    fireEvent.dragOver(row, { dataTransfer: dt });
    fireEvent.drop(row, { dataTransfer: dt });
    expect(screen.queryByText('Комплект')).toBeNull();

    fireEvent.click(screen.getByText('Корпус А'));
    const inspector = screen.getByTestId('inspector');
    expect(inspector.getAttribute('data-readonly')).toBe('true');
  });

  it('добавляет узел из палитры и дочерний узел через поповер, сохраняет дерево', () => {
    render(
      <TooltipProvider>
        <FolderTreeBuilder type={makeType('pt-1', null)} kinds={KINDS} canSetup />
      </TooltipProvider>,
    );

    expect(screen.getByText(t.emptyTitle)).toBeTruthy();
    expect(screen.queryByText(t.clearTree)).toBeNull();
    // Архивный вид в палитру не попадает
    expect(screen.queryByText('Архивный вид')).toBeNull();

    // Клик по виду в палитре добавляет корневой узел и открывает инспектор
    fireEvent.click(screen.getAllByTitle(t.addToRoot)[0]!);
    expect(screen.getByTestId('inspector')).toBeTruthy();
    expect(screen.getByRole('button', { name: t.treeHelpLabel })).toBeTruthy();

    // Добавление дочернего узла через AddChildPopover (последняя кнопка «Добавить внутрь» — в строке дерева)
    fireEvent.click(screen.getAllByRole('button', { name: t.addChild }).at(-1)!);
    const childPick = screen.getAllByRole('button', { name: 'Комплект' }).at(-1)!;
    fireEvent.click(childPick);
    expect(screen.getAllByTestId('inspector')[0]?.getAttribute('data-node-id')).toBeTruthy();

    // Сохранение валидного черновика
    const saveBtn = screen.getByRole('button', { name: t.saveTree }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    expect(mutateSpy).toHaveBeenCalledTimes(1);
    expect(mutateSpy.mock.calls[0]?.[0]).toMatchObject({ id: 'pt-1' });
    expect(mutateSpy.mock.calls[0]?.[0].folderTree).toHaveLength(2);
  });

  it('поддерживает HTML5 Drag-and-Drop из палитры и перенос узлов внутри дерева', () => {
    const r1 = makeNode({ id: 'r1', name: 'Корпус 1', sortOrder: 0 });
    const r2 = makeNode({ id: 'r2', name: 'Корпус 2', sortOrder: 1 });
    render(
      <TooltipProvider>
        <FolderTreeBuilder type={makeType('pt-1', [r1, r2])} kinds={KINDS} canSetup />
      </TooltipProvider>,
    );

    // Перетаскиваем вид из палитры в корневую область
    const paletteRow = screen.getAllByTitle(t.addToRoot)[1]!.closest('div[draggable="true"]')!;
    const kindDt = createDataTransfer();
    fireEvent.dragStart(paletteRow, { dataTransfer: kindDt });
    const rootZone = screen.getByText('Корпус 1').closest('.overflow-y-auto')!;
    fireEvent.dragOver(rootZone, { dataTransfer: kindDt });
    fireEvent.dragLeave(rootZone);
    fireEvent.drop(rootZone, { dataTransfer: kindDt });
    expect(screen.getAllByText('Комплект')).toHaveLength(2);

    // Перетаскиваем узел r2 внутрь узла r1 (центр строки: placement='inside')
    const r2El = screen.getByText('Корпус 2').closest('div[draggable="true"]')!;
    const r1El = screen.getByText('Корпус 1').closest('div[draggable="true"]')!;
    const nodeDt = createDataTransfer();
    fireEvent.dragStart(r2El, { dataTransfer: nodeDt });
    fireEvent.dragOver(r1El, { dataTransfer: nodeDt, clientY: 0.5 });
    fireEvent.drop(r1El, { dataTransfer: nodeDt, clientY: 0.5 });
    // После переноса у r2 отступ depth=1 (20px)
    expect((r2El as HTMLElement).style.paddingLeft).toBe('20px');
  });

  it('показывает ошибки дерева, блокирует сохранение и отрабатывает патч/удаление/закрытие инспектора', () => {
    const r1 = makeNode({ id: 'r1', name: 'Раздел', sortOrder: 0 });
    render(
      <TooltipProvider>
        <FolderTreeBuilder type={makeType('pt-1', [r1])} kinds={KINDS} canSetup />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByText('Раздел'));
    // Переводим в list_values без listFieldId — появляется ошибка missing_list_field
    fireEvent.click(screen.getByText('set-invalid-list'));
    expect(screen.getByText(`Раздел: ${t.problems.missing_list_field}`)).toBeTruthy();
    expect((screen.getByRole('button', { name: t.saveTree }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    // Переименование узла и закрытие инспектора
    fireEvent.click(screen.getByText('patch-name'));
    expect(screen.getByText('Обновлённая')).toBeTruthy();
    fireEvent.click(screen.getByText('close-inspector'));
    expect(screen.queryByTestId('inspector')).toBeNull();

    // Повторное открытие и удаление узла
    fireEvent.click(screen.getByText('Обновлённая'));
    fireEvent.click(screen.getByText('remove-node'));
    expect(screen.queryByText('Обновлённая')).toBeNull();
    expect(screen.getByText(t.emptyTitle)).toBeTruthy();
  });

  it('открывает диалог очистки дерева, сбрасывает черновик при смене типа и блокирует кнопки при isPending', () => {
    const r1 = makeNode({ id: 'r1', name: 'Корпус', sortOrder: 0 });
    const { rerender } = render(
      <TooltipProvider>
        <FolderTreeBuilder type={makeType('pt-1', [r1])} kinds={KINDS} canSetup />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByText('Корпус'));
    expect(screen.getByTestId('inspector')).toBeTruthy();

    // Смена type.id сбрасывает черновик и закрывает инспектор
    rerender(
      <TooltipProvider>
        <FolderTreeBuilder
          type={makeType('pt-2', [makeNode({ id: 'r2', name: 'Секция' })])}
          kinds={KINDS}
          canSetup
        />
      </TooltipProvider>,
    );
    expect(screen.queryByTestId('inspector')).toBeNull();
    expect(screen.getByText('Секция')).toBeTruthy();

    // Диалог очистки дерева: отмена, затем подтверждение
    fireEvent.click(screen.getByRole('button', { name: t.clearTree }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.cancel }));
    expect(mutateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: t.clearTree }));
    fireEvent.click(screen.getAllByRole('button', { name: t.clearTree }).at(-1)!);
    expect(mutateSpy).toHaveBeenCalledWith({ id: 'pt-2', folderTree: null, kindIds: null });

    // При isPending кнопки disabled (передаём обновлённый folderTree чтобы дерево не было пустым)
    pendingState.isPending = true;
    rerender(
      <TooltipProvider>
        <FolderTreeBuilder
          type={makeType('pt-2', [makeNode({ id: 'r3', name: 'Этаж' })])}
          kinds={KINDS}
          canSetup
        />
      </TooltipProvider>,
    );
    expect((screen.getByRole('button', { name: t.clearTree }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
