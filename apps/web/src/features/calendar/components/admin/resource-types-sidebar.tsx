import { Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { ui, type ResourceType } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { resourceIconOf, resourceToneOf } from '../../lib/resource-visual.js';

/**
 * Левая колонка вкладки «Автоматизация → Ресурсы» (#470):
 * 1-в-1 повторяет геометрию «Автоматизация → Реестры» (`registries-tab.tsx`):
 * единый тон `bg-card`, шапка `h-14 border-b border-border`, фильтр архивных
 * внутри правого края строки поиска и единственная кнопка `+` снаружи.
 */
export function ResourceTypesSidebar({
  search,
  showArchived,
  isLoading,
  types,
  activeTypeId,
  onSearchChange,
  onShowArchivedChange,
  onSelect,
  onCreate,
}: {
  search: string;
  showArchived: boolean;
  isLoading: boolean;
  types: readonly ResourceType[];
  activeTypeId: string | null;
  onSearchChange: (next: string) => void;
  onShowArchivedChange: (next: boolean) => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
}) {
  const t = ui.calendar.admin;
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-card">
      <div className="flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t.searchPlaceholder}
            aria-label={t.searchPlaceholder}
            className={cn('h-8 pl-8 text-sm', search ? 'pr-14' : 'pr-8')}
          />
          <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-0.5">
            {search ? (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label={ui.filters.reset}
                className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" strokeWidth={1.75} />
              </button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  title={t.filterButton}
                  aria-label={t.filterButton}
                  className={cn(
                    'relative flex size-6 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground',
                    showArchived ? 'text-primary' : 'text-muted-foreground',
                  )}
                >
                  <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                  {showArchived ? (
                    <span
                      aria-hidden
                      className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
                    />
                  ) : null}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-52">
                <DropdownMenuCheckboxItem
                  checked={showArchived}
                  onCheckedChange={(checked) => onShowArchivedChange(Boolean(checked))}
                >
                  {t.showArchived}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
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
        ) : types.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-muted-foreground">{t.emptyTypes}</p>
        ) : (
          types.map((type) => {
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
                  type.archivedAt && 'opacity-60',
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
          })
        )}
      </div>
    </aside>
  );
}
