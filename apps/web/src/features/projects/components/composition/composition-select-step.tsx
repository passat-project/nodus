import { Plus, Trash2 } from 'lucide-react';
import type {
  CustomFieldDefinition,
  CustomFieldValues,
  FolderTreeNode,
  NodeKind,
  ProjectFolderTree,
} from '@nodus/contracts';
import { effectiveNodeForm, formSlots, isCustomFieldValueFilled, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { ListValuesNodeControl } from './composition-list-values.js';
import type { CompositionRowEntry, CompositionSelection } from './composition-model.js';

const c = ui.projectScheme.forms.composition;

/**
 * Шаг 1 элемента «Состав проекта» (#468 п.6):
 * выбор состава по дереву типа (галочки, строки с обязательными полями папки,
 * значения списков с «Выбрать все / Снять все»). Ветви выключенной галочки скрыты.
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
  const byParent = new Map<string | null, FolderTreeNode[]>();
  for (const node of folderTree) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ru'));
  }

  const renderBranch = (parentId: string | null, depth: number) => {
    const nodes = byParent.get(parentId) ?? [];
    if (nodes.length === 0) return null;
    return (
      <div
        className={cn('flex flex-col gap-3', depth > 0 && 'ml-5 border-l border-border/60 pl-4')}
      >
        {nodes.map((node) => {
          const kind = kindsById.get(node.kindId) ?? null;
          const isBranchActive =
            node.mode === 'always' ||
            (node.mode === 'checkbox' && Boolean(selection.checked[node.id])) ||
            (node.mode === 'rows' &&
              (selection.rows[node.id] ?? []).some((r) => r.name.trim().length > 0)) ||
            (node.mode === 'list_values' && (selection.listValues[node.id] ?? []).length > 0);

          return (
            <div key={node.id} className="flex flex-col gap-2">
              <CompositionNodeControl
                node={node}
                kind={kind}
                nodeFieldDefs={nodeFieldDefs}
                selection={selection}
                disabled={disabled}
                onChange={onChange}
              />
              {isBranchActive ? renderBranch(node.id, depth + 1) : null}
            </div>
          );
        })}
      </div>
    );
  };

  return <div className="flex flex-col gap-3">{renderBranch(null, 0)}</div>;
}

/** Контрол одного узла дерева в зависимости от его режима. */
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
      <div className="flex items-center gap-2 text-sm">
        {kind ? (
          <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
        ) : null}
        <span className="font-medium text-foreground">{node.name}</span>
        <NodeChip tone="muted">{ui.projectScheme.tree.modes.always}</NodeChip>
      </div>
    );
  }

  if (node.mode === 'checkbox') {
    const checked = Boolean(selection.checked[node.id]);
    return (
      <label className="flex cursor-pointer items-center gap-2 text-sm">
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
        {kind ? (
          <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
        ) : null}
        <span className="font-medium text-foreground">{node.name}</span>
      </label>
    );
  }

  if (node.mode === 'rows') {
    const rows = selection.rows[node.id] ?? [];
    const requiredDefs = kind
      ? formSlots(effectiveNodeForm(kind, nodeFieldDefs))
          .filter(
            (slot) =>
              slot.state === 'required' &&
              !Object.prototype.hasOwnProperty.call(node.presetFields ?? {}, slot.fieldId),
          )
          .map((slot) => nodeFieldDefs.find((d) => d.id === slot.fieldId))
          .filter((d): d is CustomFieldDefinition => d !== undefined && d.type !== 'counter')
      : [];

    const setRows = (nextRows: CompositionRowEntry[]) =>
      onChange({ ...selection, rows: { ...selection.rows, [node.id]: nextRows } });

    const addRow = () =>
      setRows([...rows, { id: `r_${Date.now()}_${rows.length}`, name: '', customFields: {} }]);

    const patchRow = (rowId: string, patch: Partial<CompositionRowEntry>) =>
      setRows(rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)));

    const patchRowField = (
      rowId: string,
      fieldId: string,
      val: CustomFieldValues[string] | null,
    ) => {
      setRows(
        rows.map((r) => {
          if (r.id !== rowId) return r;
          const next = { ...r.customFields };
          if (val === null) delete next[fieldId];
          else next[fieldId] = val;
          return { ...r, customFields: next };
        }),
      );
    };

    return (
      <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/15 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            {kind ? (
              <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
            ) : null}
            <span>{node.name}</span>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={addRow}>
            <Plus data-icon="inline-start" className="size-4" strokeWidth={1.75} />
            {c.addRow}
          </Button>
        </div>
        {rows.length > 0 ? (
          <div className="flex flex-col gap-2">
            {rows.map((row) => (
              <div
                key={row.id}
                className="flex flex-wrap items-start gap-2 rounded-md border border-border/60 bg-background p-2"
              >
                <Input
                  value={row.name}
                  disabled={disabled}
                  placeholder={c.rowNamePlaceholder}
                  className="h-8 min-w-44 flex-1"
                  onChange={(e) => patchRow(row.id, { name: e.target.value })}
                />
                {requiredDefs.map((def) => {
                  const val = row.customFields[def.id];
                  const empty = !isCustomFieldValueFilled(val);
                  return (
                    <div key={def.id} className="flex min-w-40 flex-1 flex-col gap-1">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        {def.name}
                        <span className="ml-0.5 text-danger">*</span>
                      </span>
                      <div className={cn('rounded-md', empty && 'ring-1 ring-danger/70')}>
                        <CustomFieldEditor
                          definition={def}
                          value={val}
                          refs={[]}
                          variant="form"
                          disabled={disabled}
                          onCommit={(nextVal) => patchRowField(row.id, def.id, nextVal)}
                        />
                      </div>
                    </div>
                  );
                })}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled}
                  aria-label={c.previewRemoveFolder}
                  onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
                >
                  <Trash2 className="size-4 text-muted-foreground" strokeWidth={1.75} />
                </Button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <ListValuesNodeControl
      node={node}
      kind={kind}
      nodeFieldDefs={nodeFieldDefs}
      selected={selection.listValues[node.id] ?? []}
      disabled={disabled}
      onChange={(nextIds) =>
        onChange({ ...selection, listValues: { ...selection.listValues, [node.id]: nextIds } })
      }
    />
  );
}
