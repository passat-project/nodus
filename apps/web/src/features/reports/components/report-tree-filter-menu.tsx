import { SlidersHorizontal } from 'lucide-react';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

export interface ReportTreeFilterMenuProps {
  /** Флаг активного фильтра «Только избранные». */
  onlyFavorites: boolean;
  onOnlyFavoritesChange: (value: boolean) => void;
}

/**
 * Компактная кнопка-фильтр внутри правого края поля поиска дерева отчётов (#1466):
 * повторяет живой эталон `KbTreeFilterMenu` и `RegistryListFilterMenu` — вся фильтрация
 * списка спрятана внутрь строки поиска без отдельных кнопок снаружи.
 */
export function ReportTreeFilterMenu({
  onlyFavorites,
  onOnlyFavoritesChange,
}: ReportTreeFilterMenuProps) {
  const hasActiveFilter = onlyFavorites;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-compact-btn=""
          title={ui.reports.tree.filterButton}
          aria-label={ui.reports.tree.filterButton}
          className={cn(
            'relative flex size-6 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground',
            hasActiveFilter ? 'text-primary' : 'text-muted-foreground',
          )}
        >
          <SlidersHorizontal className="size-3.5" />
          {hasActiveFilter ? (
            <span
              aria-hidden="true"
              className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuCheckboxItem
          checked={onlyFavorites}
          onCheckedChange={(checked) => onOnlyFavoritesChange(Boolean(checked))}
        >
          {ui.reports.tree.filterFavoritesOnly}
        </DropdownMenuCheckboxItem>
        {hasActiveFilter ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onOnlyFavoritesChange(false)}>
              {ui.reports.tree.filterReset}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
