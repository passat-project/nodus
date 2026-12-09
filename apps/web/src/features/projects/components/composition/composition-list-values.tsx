import type { CustomFieldDefinition, FolderTreeNode } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { useDictionaryItems } from '../../../../shared/dictionaries/queries.js';

const c = ui.projectScheme.forms.composition;

/** Извлекает короткий шифр марки из названия формата «КОД — Полное описание» (иначе отдаёт имя целиком). */
function compactOptionLabel(name: string): { short: string; full: string } {
  const sep = name.indexOf(' — ');
  if (sep > 0 && sep <= 12) {
    return { short: name.slice(0, sep), full: name };
  }
  return { short: name, full: name };
}

/**
 * Выбор значений справочника для узла режима `list_values` (#468):
 * родное плоское поле формы (`NodeLabel` сверху + одна строчка компактных пилюль марок),
 * без вложенной рамки и чёрных фонов; полное название марки — в подсказке `title`.
 */
export function ListValuesNodeControl({
  node,
  nodeFieldDefs,
  selected,
  disabled,
  onChange,
}: {
  node: FolderTreeNode;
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
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <NodeLabel label={node.name} count={selected.length > 0 ? selected.length : undefined} />
        {visibleItems.length > 0 && !disabled ? (
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onChange(visibleItems.map((i) => i.id))}
            >
              {c.selectAll}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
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
          const { short, full } = compactOptionLabel(item.name);
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              title={full}
              onClick={() => toggle(item.id)}
              className={cn(
                'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors',
                active
                  ? 'border-primary/50 bg-primary/15 text-primary'
                  : 'border-border/60 bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <span className="optical-center">{short}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
