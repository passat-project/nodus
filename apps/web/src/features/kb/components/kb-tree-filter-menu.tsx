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

const t = ui.kb;

/** Параметры меню фильтров дерева базы знаний внутри строки поиска. */
export interface KbTreeFilterMenuProps {
  canEdit: boolean;
  pinnedOnly: boolean;
  draftsOnly: boolean;
  includeArchived: boolean;
  onPinnedOnlyChange: (value: boolean) => void;
  onDraftsOnlyChange: (value: boolean) => void;
  onIncludeArchivedChange: (value: boolean) => void;
}

/**
 * Компактная кнопка-фильтр внутри правого края поля поиска дерева БЗ (#1208):
 * объединяет фильтры «Только закреплённые», «Только черновики» и «Показать архив»
 * без отдельного нижнего бара переключателей.
 */
export function KbTreeFilterMenu({
  canEdit,
  pinnedOnly,
  draftsOnly,
  includeArchived,
  onPinnedOnlyChange,
  onDraftsOnlyChange,
  onIncludeArchivedChange,
}: KbTreeFilterMenuProps) {
  const hasActiveFilter = pinnedOnly || draftsOnly || includeArchived;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={t.filterButton}
          aria-label={t.filterButton}
          className={cn(
            'relative flex size-6 items-center justify-center rounded transition-colors hover:bg-accent hover:text-foreground',
            hasActiveFilter ? 'text-primary' : 'text-muted-foreground',
          )}
        >
          <SlidersHorizontal className="size-3.5" />
          {hasActiveFilter ? (
            <span
              aria-hidden
              className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuCheckboxItem
          checked={pinnedOnly}
          onCheckedChange={(checked) => onPinnedOnlyChange(Boolean(checked))}
        >
          {t.filterPinnedOnly}
        </DropdownMenuCheckboxItem>
        {canEdit ? (
          <>
            <DropdownMenuCheckboxItem
              checked={draftsOnly}
              onCheckedChange={(checked) => onDraftsOnlyChange(Boolean(checked))}
            >
              {t.filterDraftsOnly}
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={includeArchived}
              onCheckedChange={(checked) => onIncludeArchivedChange(Boolean(checked))}
            >
              {t.showArchived}
            </DropdownMenuCheckboxItem>
          </>
        ) : null}
        {hasActiveFilter ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                onPinnedOnlyChange(false);
                onDraftsOnlyChange(false);
                onIncludeArchivedChange(false);
              }}
            >
              {t.filterReset}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
