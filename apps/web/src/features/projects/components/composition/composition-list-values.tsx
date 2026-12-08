import type { CustomFieldDefinition, FolderTreeNode, NodeKind } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';

const c = ui.projectScheme.forms.composition;

/** Выбор значений справочника для узла режима `list_values` (удалённые значения скрыты, #468). */
export function ListValuesNodeControl({
  node,
  kind,
  nodeFieldDefs,
  selected,
  disabled,
  onChange,
}: {
  node: FolderTreeNode;
  kind: NodeKind | null;
  nodeFieldDefs: readonly CustomFieldDefinition[];
  selected: readonly string[];
  disabled: boolean;
  onChange: (nextIds: string[]) => void;
}) {
  const def = nodeFieldDefs.find((d) => d.id === node.listFieldId) ?? null;
  const { data: items = [] } = useDictionaryItems(def?.dictionary?.code ?? null);
  const allowedSet = node.allowedOptionIds ? new Set(node.allowedOptionIds) : null;
  const visibleItems = items.filter(
    (item) => item.isActive && (!allowedSet || allowedSet.has(item.id)),
  );
  const selectedSet = new Set(selected);

  const toggle = (id: string) => {
    const next = selectedSet.has(id) ? selected.filter((x) => x !== id) : [...selected, id];
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/15 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          {kind ? (
            <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 rounded" />
          ) : null}
          <span>{node.name}</span>
        </div>
        {visibleItems.length > 0 && !disabled ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => onChange(visibleItems.map((i) => i.id))}
            >
              {c.selectAll}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => onChange([])}
            >
              {c.clearAll}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {visibleItems.map((item) => {
          const active = selectedSet.has(item.id);
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              onClick={() => toggle(item.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                active
                  ? 'border-primary/60 bg-primary/10 text-foreground'
                  : 'border-border/70 bg-background text-muted-foreground hover:bg-accent/40 hover:text-foreground',
              )}
            >
              <span className="optical-center">{item.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
