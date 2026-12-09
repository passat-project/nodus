import type {
  CustomFieldDefinition,
  FolderTreeNode,
  NodeKind,
  ProjectFolderTree,
} from '@nodus/contracts';
import { effectiveNodeForm, formSlots, ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { ListValuesNodeControl } from './composition-list-values.js';
import type { CompositionRowEntry, CompositionSelection } from './composition-model.js';
import { CompactRowsTagInput, DetailedRowsInput } from './composition-rows-input.js';

/**
 * Разворачивает дерево типа в плоский упорядоченный список полей (pre-order):
 * ветви выключенной галочки (`checkbox`) пропускаются, а остальные уровни идут
 * обычными плоскими полями формы без отступов-лесенок и вертикальных линий.
 */
function flattenCompositionNodes(
  folderTree: ProjectFolderTree,
  selection: CompositionSelection,
): FolderTreeNode[] {
  const byParent = new Map<string | null, FolderTreeNode[]>();
  for (const node of folderTree) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));
  }

  const flat: FolderTreeNode[] = [];
  const visit = (parentId: string | null) => {
    for (const node of byParent.get(parentId) ?? []) {
      flat.push(node);
      if (node.mode === 'checkbox' && !selection.checked[node.id]) continue;
      visit(node.id);
    }
  };
  visit(null);
  return flat;
}

/** Обязательные пользовательские атрибуты вида папки, не заданные пресетом узла. */
function requiredDefsOf(
  node: FolderTreeNode,
  kind: NodeKind | null,
  nodeFieldDefs: readonly CustomFieldDefinition[],
): CustomFieldDefinition[] {
  if (!kind) return [];
  return formSlots(effectiveNodeForm(kind, nodeFieldDefs))
    .filter(
      (slot) =>
        slot.state === 'required' &&
        !Object.prototype.hasOwnProperty.call(node.presetFields ?? {}, slot.fieldId),
    )
    .map((slot) => nodeFieldDefs.find((d) => d.id === slot.fieldId))
    .filter((d): d is CustomFieldDefinition => d !== undefined && d.type !== 'counter');
}

/**
 * Плоская форма выбора состава проекта (#468 п.6):
 * вместо «второго дерева» с лесенками и рамками показывает каждый уровень
 * как обычное родное поле окна Nodus (`NodeLabel` сверху + компактный контрол:
 * тег-инпут по Enter для списков вроде «Стадия»/«Здание», компактные чипы марок,
 * галочки). Заполнять поля можно в любом порядке — ничего не «выпрыгивает».
 */
export function CompositionSelectStep({
  folderTree,
  kindsById,
  nodeFieldDefs,
  selection,
  disabled,
  onChange,
}: {
  folderTree: ProjectFolderTree;
  kindsById: ReadonlyMap<string, NodeKind>;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  selection: CompositionSelection;
  disabled: boolean;
  onChange: (next: CompositionSelection) => void;
}) {
  const nodes = flattenCompositionNodes(folderTree, selection);
  const rowsNodes = nodes.filter((n) => n.mode === 'rows');
  const pairRows =
    rowsNodes.length >= 2 &&
    rowsNodes.every(
      (n) => requiredDefsOf(n, kindsById.get(n.kindId) ?? null, nodeFieldDefs).length === 0,
    );

  return (
    <div className="grid grid-cols-1 gap-x-3 gap-y-3 @min-[30rem]:grid-cols-2">
      {nodes.map((node) => {
        const kind = kindsById.get(node.kindId) ?? null;
        const isHalf = pairRows && node.mode === 'rows';
        return (
          <div key={node.id} className={cn('min-w-0', !isHalf && '@min-[30rem]:col-span-2')}>
            <CompositionNodeControl
              node={node}
              kind={kind}
              nodeFieldDefs={nodeFieldDefs}
              selection={selection}
              disabled={disabled}
              onChange={onChange}
            />
          </div>
        );
      })}
    </div>
  );
}

/** Контрол одного поля состава в едином стиле формы Nodus (`NodeLabel` + контрол `h-8`). */
function CompositionNodeControl({
  node,
  kind,
  nodeFieldDefs,
  selection,
  disabled,
  onChange,
}: {
  node: FolderTreeNode;
  kind: NodeKind | null;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  selection: CompositionSelection;
  disabled: boolean;
  onChange: (next: CompositionSelection) => void;
}) {
  if (node.mode === 'always') {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <NodeLabel label={node.name} />
        <NodeChip tone="muted">{ui.projectScheme.tree.modes.always}</NodeChip>
      </div>
    );
  }

  if (node.mode === 'checkbox') {
    const checked = Boolean(selection.checked[node.id]);
    return (
      <label className="flex h-8 cursor-pointer items-center gap-2 text-sm text-foreground">
        <Checkbox
          checked={checked}
          disabled={disabled}
          onCheckedChange={(v) =>
            onChange({
              ...selection,
              checked: { ...selection.checked, [node.id]: v === true },
            })
          }
        />
        <span>{node.name}</span>
      </label>
    );
  }

  if (node.mode === 'rows') {
    const rows = selection.rows[node.id] ?? [];
    const requiredDefs = requiredDefsOf(node, kind, nodeFieldDefs);
    const setRows = (nextRows: CompositionRowEntry[]) =>
      onChange({ ...selection, rows: { ...selection.rows, [node.id]: nextRows } });

    if (requiredDefs.length === 0) {
      return (
        <CompactRowsTagInput label={node.name} rows={rows} disabled={disabled} onChange={setRows} />
      );
    }

    return (
      <DetailedRowsInput
        label={node.name}
        rows={rows}
        requiredDefs={requiredDefs}
        disabled={disabled}
        onChange={setRows}
      />
    );
  }

  return (
    <ListValuesNodeControl
      node={node}
      nodeFieldDefs={nodeFieldDefs}
      selected={selection.listValues[node.id] ?? []}
      disabled={disabled}
      onChange={(nextIds) =>
        onChange({ ...selection, listValues: { ...selection.listValues, [node.id]: nextIds } })
      }
    />
  );
}
