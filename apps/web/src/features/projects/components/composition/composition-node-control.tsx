import type {
  CustomFieldDefinition,
  FolderNodeDisplay,
  FolderTreeNode,
  NodeKind,
  ProjectFolderTree,
} from '@nodus/contracts';
import { effectiveNodeForm, formSlots, ui } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { ListValuesNodeControl } from './composition-list-values.js';
import type { CompositionRowEntry, CompositionSelection } from './composition-model.js';
import { CompactRowsTagInput, DetailedRowsInput } from './composition-rows-input.js';

const pf = ui.projectScheme.forms;

/** Обязательные пользовательские атрибуты вида папки, не заданные пресетом узла. */
export function requiredDefsOfFolderNode(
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

/** Находит выключенного предка-галочку (`checkbox`), если такой блокирует ветку узла. */
function disabledCheckboxAncestor(
  node: FolderTreeNode,
  folderTree: ProjectFolderTree,
  selection: CompositionSelection,
): FolderTreeNode | null {
  const byId = new Map(folderTree.map((n) => [n.id, n]));
  let cursor = node.parentId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    if (parent.mode === 'checkbox' && !selection.checked[parent.id]) return parent;
    cursor = parent.parentId;
  }
  return null;
}

/**
 * Самостоятельное поле одного узла дерева папок в форме создания проекта и окнах кнопок (#468):
 * - отображает родной контрол Nodus (`Switch` в рамке `h-8`, тег-инпут по Enter, чипы/шифры/мультиселект);
 * - тихо подсказывает контекст родительского уровня («в «Родитель»»), чтобы плоская форма не теряла иерархию;
 * - мягко приглушает узел без прыжков раскладки, если в его ветке выключена родительская галочка.
 */
export function FolderNodeField({
  node,
  folderTree,
  kind,
  nodeFieldDefs,
  selection,
  label,
  hint,
  display,
  disabled,
  onChange,
}: {
  node: FolderTreeNode;
  folderTree: ProjectFolderTree;
  kind: NodeKind | null;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  selection: CompositionSelection;
  label?: string | null;
  hint?: string | null;
  display?: FolderNodeDisplay;
  disabled: boolean;
  onChange: (next: CompositionSelection) => void;
}) {
  const parent = node.parentId ? (folderTree.find((n) => n.id === node.parentId) ?? null) : null;
  const blockedBy = disabledCheckboxAncestor(node, folderTree, selection);
  const effectiveDisabled = disabled || blockedBy !== null;
  const displayLabel = label?.trim() || node.name;
  const contextNote = blockedBy
    ? pf.folderNodeEnableParent.replace('{parent}', blockedBy.name)
    : parent
      ? pf.folderNodeContext.replace('{parent}', parent.name)
      : null;

  if (node.mode === 'always') {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <NodeLabel label={displayLabel} />
          <NodeChip tone="muted">{ui.projectScheme.tree.modes.always}</NodeChip>
        </div>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
    );
  }

  if (node.mode === 'checkbox') {
    const checked = Boolean(selection.checked[node.id]);
    return (
      <div className={cn('flex flex-col gap-1.5', blockedBy && 'opacity-50')}>
        <div className="flex min-w-0 flex-wrap items-baseline gap-1.5">
          <NodeLabel label={displayLabel} />
          {contextNote ? (
            <span className="text-xs font-normal text-muted-foreground">{contextNote}</span>
          ) : null}
        </div>
        <label
          className={cn(
            'flex h-8 w-full items-center justify-between gap-2 rounded-lg border border-input px-2.5 text-sm',
            effectiveDisabled ? 'cursor-default' : 'cursor-pointer hover:bg-accent/40',
          )}
        >
          <span className={checked ? 'text-foreground' : 'text-muted-foreground'}>
            {checked ? ui.forms.builder.yes : ui.forms.builder.no}
          </span>
          <Switch
            checked={checked}
            disabled={effectiveDisabled}
            onCheckedChange={(v) =>
              onChange({
                ...selection,
                checked: { ...selection.checked, [node.id]: v === true },
              })
            }
          />
        </label>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
    );
  }

  if (node.mode === 'rows') {
    const rows = selection.rows[node.id] ?? [];
    const requiredDefs = requiredDefsOfFolderNode(node, kind, nodeFieldDefs);
    const setRows = (nextRows: CompositionRowEntry[]) =>
      onChange({ ...selection, rows: { ...selection.rows, [node.id]: nextRows } });

    return (
      <div className={cn(blockedBy && 'opacity-50')}>
        {requiredDefs.length === 0 ? (
          <CompactRowsTagInput
            label={displayLabel}
            contextNote={contextNote}
            hint={hint}
            rows={rows}
            disabled={effectiveDisabled}
            onChange={setRows}
          />
        ) : (
          <DetailedRowsInput
            label={displayLabel}
            contextNote={contextNote}
            hint={hint}
            rows={rows}
            requiredDefs={requiredDefs}
            disabled={effectiveDisabled}
            onChange={setRows}
          />
        )}
      </div>
    );
  }

  return (
    <div className={cn(blockedBy && 'opacity-50')}>
      <ListValuesNodeControl
        node={node}
        label={displayLabel}
        contextNote={contextNote}
        hint={hint}
        display={display ?? 'chips'}
        nodeFieldDefs={nodeFieldDefs}
        selected={selection.listValues[node.id] ?? []}
        disabled={effectiveDisabled}
        onChange={(nextIds) =>
          onChange({ ...selection, listValues: { ...selection.listValues, [node.id]: nextIds } })
        }
      />
    </div>
  );
}
