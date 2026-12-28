import { useMemo } from 'react';
import { filtersStrings } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { AddFilterFieldPopover } from './add-filter-field-popover.js';
import { FilterFieldControl } from './filter-field-control.js';
import { isActiveFilter, type FilterFieldDef } from './list-filters.js';
import type { FilterWorkspaceState } from './use-filter-workspace.js';
import type { FilterPreset } from './use-list-toolbar.js';
import { WorkspaceFilterSidebar } from './workspace-filter-sidebar.js';

/**
 * Компактная панель универсальных фильтров (#1319, модель Битрикс24):
 * - Слева: единый список «Фильтры» (встроенные, общие компании, личные) без дублирования «Видов»,
 *   со значком колонок, скрепкой по умолчанию, редактированием и инлайн-сохранением.
 * - Справа: только выбранные видимые поля (4–5 по умолчанию) с простыми операторами
 *   и кнопкой «+ Добавить поле»; Группировка и Итоги вынесены в окно «Расширенный фильтр».
 */
export function WorkspaceFilterPanel<T>({
  workspace,
  defs,
  builtinPresets = [],
  hasActiveExt = false,
  columnsMode = 'columns',
  onOpenAdvanced,
  onOpenApplyForAll,
}: {
  workspace: FilterWorkspaceState;
  defs: readonly FilterFieldDef<T>[];
  builtinPresets?: readonly FilterPreset[];
  hasActiveExt?: boolean;
  /** Режим подписей сохранённого состава полей: колонки таблицы или поля карточек канбана (#1925). */
  columnsMode?: 'columns' | 'card_fields';
  onOpenAdvanced: (editViewId?: string | null) => void;
  onOpenApplyForAll: () => void;
}) {
  const p = filtersStrings.panel;

  // Поля к показу: сохранённые видимые + активные непустые поля (чтобы пользователь видел активные условия).
  const shownDefs = useMemo(() => {
    const byId = new Map(defs.map((d) => [d.id, d]));
    const seen = new Set<string>();
    const list: FilterFieldDef<T>[] = [];
    for (const id of workspace.visibleFieldIds) {
      const def = byId.get(id);
      if (def && !def.hidden && !seen.has(id)) {
        seen.add(id);
        list.push(def);
      }
    }
    for (const def of defs) {
      if (def.hidden || seen.has(def.id)) continue;
      if (isActiveFilter(workspace.filters[def.id])) {
        seen.add(def.id);
        list.push(def);
      }
    }
    return list;
  }, [defs, workspace.filters, workspace.visibleFieldIds]);

  return (
    <div className="flex max-h-[var(--radix-popover-content-available-height)] min-h-0">
      <WorkspaceFilterSidebar
        workspace={workspace}
        builtinPresets={builtinPresets}
        columnsMode={columnsMode}
        onOpenAdvanced={onOpenAdvanced}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col p-3">
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
          {workspace.hasComplexTree || hasActiveExt ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-xs text-foreground">
              <span>{p.complexActiveBanner}</span>
              {workspace.advancedEnabled ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-primary"
                  onClick={() => onOpenAdvanced(workspace.activeViewId)}
                >
                  {p.openAdvanced}
                </Button>
              ) : null}
            </div>
          ) : null}

          {workspace.serverFilter.exceedsUrlLimit ? (
            <div className="rounded-md bg-warning/15 px-2.5 py-1.5 text-xs text-foreground">
              {p.urlLimitHint}
            </div>
          ) : null}

          {shownDefs.map((def) => (
            <FilterFieldControl
              key={def.id}
              def={def}
              value={workspace.filters[def.id]}
              onChange={(v) => workspace.setFilter(def.id, v)}
              enhanced
              onHide={def.type === 'toggle' ? undefined : () => workspace.hideVisibleField(def.id)}
            />
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
          <div className="flex items-center gap-1">
            <AddFilterFieldPopover
              defs={defs}
              visibleIds={workspace.visibleFieldIds}
              onToggleField={(id, show) =>
                show ? workspace.addVisibleField(id) : workspace.hideVisibleField(id)
              }
            />
            <Button
              type="button"
              variant="ghost"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                workspace.resetAll();
                workspace.onApplyTaskScope?.('mine', { activeViewId: null, tree: null });
              }}
            >
              {p.resetAll}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            {(workspace.canCreateCompanyFilter ?? workspace.canManageCompanyDefaults) ? (
              <button
                type="button"
                onClick={onOpenApplyForAll}
                className="rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {p.applyForAllBtn}
              </button>
            ) : null}
            {workspace.advancedEnabled ? (
              <button
                type="button"
                onClick={() => onOpenAdvanced(workspace.activeViewId)}
                className="rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {p.advancedFilterLink}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
