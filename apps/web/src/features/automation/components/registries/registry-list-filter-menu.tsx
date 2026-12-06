import { SlidersHorizontal } from 'lucide-react';
import { ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Кнопка-фильтр внутри правого края строки поиска списка реестров (#636):
 * повторяет канон дерева Базы знаний (`KbTreeFilterMenu`) — фильтры живут
 * в поиске, а не отдельными кнопками рядом. Активный фильтр — точка-индикатор.
 */
export function RegistryListFilterMenu({
  showArchived,
  onShowArchivedChange,
}: {
  showArchived: boolean;
  onShowArchivedChange: (value: boolean) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={ui.registries.filterButton}
          aria-label={ui.registries.filterButton}
          className={cn(
            'relative flex size-6 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground',
            showArchived ? 'text-primary' : 'text-muted-foreground',
          )}
        >
          <SlidersHorizontal className="size-3.5" />
          {showArchived ? (
            <span
              aria-hidden
              className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuCheckboxItem
          checked={showArchived}
          onCheckedChange={(checked) => onShowArchivedChange(Boolean(checked))}
        >
          {ui.registries.showArchived}
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
