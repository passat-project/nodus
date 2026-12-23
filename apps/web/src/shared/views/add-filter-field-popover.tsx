import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { filterWithLayoutFallback, filtersStrings } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';

import type { FilterFieldDef } from './list-filters.js';

/**
 * Поповер «+ Добавить поле» для компактной панели фильтров (#1319, Битрикс24).
 * Группирует поля на «Основные поля» и «Атрибуты» с живым поиском.
 */
export function AddFilterFieldPopover<T>({
  defs,
  visibleIds,
  onToggleField,
}: {
  defs: readonly FilterFieldDef<T>[];
  visibleIds: readonly string[];
  onToggleField: (fieldId: string, show: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const s = filtersStrings.panel;

  const visibleSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const q = search.trim();

  const { systemFields, customFields } = useMemo(() => {
    const visibleDefs = defs.filter((d) => !d.hidden);
    const eligible = q
      ? filterWithLayoutFallback(visibleDefs, q, (d, needle) =>
          d.label.toLowerCase().includes(needle),
        )
      : visibleDefs;
    const sys: FilterFieldDef<T>[] = [];
    const cf: FilterFieldDef<T>[] = [];
    for (const d of eligible) {
      if (
        d.id.startsWith('cf.') ||
        d.id.startsWith('ind.') ||
        d.id.startsWith('ancestor.') ||
        d.group
      ) {
        cf.push(d);
      } else {
        sys.push(d);
      }
    }
    return { systemFields: sys, customFields: cf };
  }, [defs, q]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <Plus className="size-3.5" strokeWidth={1.75} />
          {s.addField}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-64 p-2"
        onEscapeKeyDown={(e) => {
          e.stopPropagation();
          setOpen(false);
        }}
      >
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={s.addFieldSearch}
          className="mb-2 h-8 text-sm"
        />
        <div className="max-h-64 overflow-y-auto">
          {systemFields.length > 0 ? (
            <div className="mb-2">
              <NodeLabel label={s.systemFieldsGroup} className="px-1.5 pb-1" />
              {systemFields.map((def) => {
                const checked = visibleSet.has(def.id);
                return (
                  <label
                    key={def.id}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent/60"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(v) => onToggleField(def.id, v === true)}
                    />
                    <span className="min-w-0 flex-1 text-foreground">{def.label}</span>
                  </label>
                );
              })}
            </div>
          ) : null}
          {customFields.length > 0 ? (
            <div>
              <NodeLabel label={s.customFieldsGroup} className="px-1.5 pb-1" />
              {customFields.map((def) => {
                const checked = visibleSet.has(def.id);
                return (
                  <label
                    key={def.id}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent/60"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(v) => onToggleField(def.id, v === true)}
                    />
                    <span className="min-w-0 flex-1 text-foreground">{def.label}</span>
                  </label>
                );
              })}
            </div>
          ) : null}
          {systemFields.length === 0 && customFields.length === 0 ? (
            <div className="py-4 text-center text-xs text-muted-foreground">
              {filtersStrings.subjectPicker.emptySearch}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
