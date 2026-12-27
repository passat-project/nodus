import { Building2, Columns3, Pin, Plus } from 'lucide-react';
import { BUILTIN_TASK_RECENT_14D_ID, filtersStrings, ui, type SavedView } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import type { FilterWorkspaceState } from './use-filter-workspace.js';

/** Левая колонка окна «Расширенный фильтр» со списком готовых, общих и личных фильтров (#1319). */
export function AdvancedFilterSidebar({
  workspace,
  editingViewId,
  editingBuiltin,
  columnsMode = 'columns',
  onSelectBuiltinRecent14d,
  onSelectView,
  onStartNew,
}: {
  workspace: FilterWorkspaceState;
  editingViewId: string | null;
  editingBuiltin: string | null;
  /** Режим подписей сохранённого состава полей: колонки таблицы или поля карточек канбана (#1925). */
  columnsMode?: 'columns' | 'card_fields';
  onSelectBuiltinRecent14d: () => void;
  onSelectView: (view: SavedView) => void;
  onStartNew: () => void;
}) {
  const s = filtersStrings.advanced;
  const p = filtersStrings.panel;

  return (
    <div className="flex w-56 shrink-0 flex-col border-r border-border bg-muted/40 p-2">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {workspace.entity === 'task' ? (
          <button
            type="button"
            onClick={onSelectBuiltinRecent14d}
            className={cn(
              'mb-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
              editingBuiltin === BUILTIN_TASK_RECENT_14D_ID && 'bg-accent font-medium',
            )}
          >
            <span className="min-w-0 flex-1">{p.builtinRecent14d}</span>
          </button>
        ) : null}
        {workspace.views.map((v) => {
          const active = editingViewId === v.id;
          const pinned =
            workspace.effectivePin?.kind === 'view' && workspace.effectivePin.viewId === v.id;
          return (
            <div
              key={v.id}
              className={cn(
                'group mb-0.5 flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-accent/60',
                active && 'bg-accent font-medium',
              )}
            >
              <button
                type="button"
                onClick={() => onSelectView(v)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm text-foreground"
              >
                {v.level === 'company' || v.level === 'project' ? (
                  <Building2 className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                ) : null}
                <span className="min-w-0 flex-1">{v.name}</span>
              </button>
              {v.includeColumns ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Columns3
                      className="size-3 shrink-0 text-muted-foreground"
                      strokeWidth={1.75}
                    />
                  </TooltipTrigger>
                  <TooltipContent>
                    {columnsMode === 'card_fields'
                      ? p.cardFieldsBadgeTooltip
                      : p.columnsBadgeTooltip}
                  </TooltipContent>
                </Tooltip>
              ) : null}
              <button
                type="button"
                onClick={() => workspace.togglePinRef({ kind: 'view', viewId: v.id })}
                aria-label={pinned ? ui.filters.unpin : ui.filters.pin}
                className={cn(
                  'shrink-0 rounded p-0.5',
                  pinned
                    ? 'text-primary'
                    : 'text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground',
                )}
              >
                <Pin className={cn('size-3', pinned && 'fill-current')} strokeWidth={1.75} />
              </button>
            </div>
          );
        })}
      </div>
      <Button
        type="button"
        variant="ghost"
        className="mt-2 h-8 w-full justify-start gap-1.5 px-2 text-sm text-muted-foreground hover:text-foreground"
        onClick={onStartNew}
      >
        <Plus className="size-3.5" strokeWidth={1.75} />
        {s.newFilter}
      </Button>
    </div>
  );
}
