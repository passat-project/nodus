import { ChevronDown, ChevronRight, Plus, Search, X } from 'lucide-react';
import { ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { resourceIconOf, resourceToneOf } from '../../lib/resource-visual.js';

/** Левая колонка вкладки «Автоматизация → Ресурсы» (шапка `h-14`, живые типы и свёрнутый архив). */
export function ResourceTypesSidebar({
  search,
  isLoading,
  liveTypes,
  archivedTypes,
  activeTypeId,
  archiveExpanded,
  onSearchChange,
  onToggleArchive,
  onSelect,
  onCreate,
}: {
  search: string;
  isLoading: boolean;
  liveTypes: readonly ResourceType[];
  archivedTypes: readonly ResourceType[];
  activeTypeId: string | null;
  archiveExpanded: boolean;
  onSearchChange: (next: string) => void;
  onToggleArchive: () => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
}) {
  const t = ui.calendar.admin;
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-muted/20">
      <div className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t.searchPlaceholder}
            aria-label={t.searchPlaceholder}
            className="h-8 pr-7 pl-8 text-sm"
          />
          {search ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label={ui.filters.reset}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t.createType}
          title={t.createType}
          onClick={onCreate}
          className="size-8 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-4" strokeWidth={1.75} />
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
        {isLoading ? (
          <p className="px-2 py-4 text-center text-xs text-muted-foreground">{ui.common.loading}</p>
        ) : liveTypes.length === 0 && archivedTypes.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-muted-foreground">{t.emptyTypes}</p>
        ) : (
          <>
            {liveTypes.map((type) => {
              const Icon = resourceIconOf(type.icon);
              const tone = resourceToneOf(type.color);
              const active = type.id === activeTypeId;
              return (
                <button
                  key={type.id}
                  type="button"
                  onClick={() => onSelect(type.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                    active
                      ? 'bg-accent font-medium text-foreground'
                      : 'text-secondary-foreground hover:bg-accent/50',
                  )}
                >
                  <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} />
                  <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span className="min-w-0 flex-1 truncate">{type.name}</span>
                  {type.resourcesCount > 0 ? (
                    <CountBadge count={type.resourcesCount} tone="muted" />
                  ) : null}
                </button>
              );
            })}

            {archivedTypes.length > 0 ? (
              <div className="mt-2 pt-2">
                <button
                  type="button"
                  onClick={onToggleArchive}
                  className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  {archiveExpanded ? (
                    <ChevronDown className="size-3.5" />
                  ) : (
                    <ChevronRight className="size-3.5" />
                  )}
                  <span>{t.archiveGroup}</span>
                  <CountBadge count={archivedTypes.length} tone="muted" />
                </button>
                {archiveExpanded
                  ? archivedTypes.map((type) => {
                      const Icon = resourceIconOf(type.icon);
                      const active = type.id === activeTypeId;
                      return (
                        <button
                          key={type.id}
                          type="button"
                          onClick={() => onSelect(type.id)}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm opacity-65 transition-colors',
                            active
                              ? 'bg-accent font-medium text-foreground'
                              : 'text-secondary-foreground hover:bg-accent/50',
                          )}
                        >
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate">{type.name}</span>
                        </button>
                      );
                    })
                  : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}
