import { SlidersHorizontal } from 'lucide-react';
import { ui, type KbSpaceSearchHit } from '@nodus/contracts';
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
          data-compact-btn=""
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

/** Список совпадений при живом поиске внутри открытой базы знаний. */
export function KbTreeSearchResults({
  searching,
  hits,
  selectedPageId,
  onSelectPage,
}: {
  searching: boolean;
  hits: readonly KbSpaceSearchHit[];
  selectedPageId: string | null;
  onSelectPage: (pageId: string) => void;
}) {
  return (
    <div className="space-y-1">
      {searching ? (
        <p className="px-2 py-3 text-xs text-muted-foreground">{t.searchSearching}</p>
      ) : hits.length > 0 ? (
        hits.map((hit) => (
          <button
            key={hit.id}
            type="button"
            onClick={() => onSelectPage(hit.id)}
            className={cn(
              'flex w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors',
              selectedPageId === hit.id ? 'bg-accent text-foreground' : 'hover:bg-accent/50',
            )}
          >
            <span className="line-clamp-2 text-sm font-medium leading-snug">{hit.title}</span>
            {hit.pathLabel ? (
              <span className="truncate text-[11px] text-muted-foreground">{hit.pathLabel}</span>
            ) : null}
            {hit.snippet ? (
              <span className="line-clamp-2 text-xs text-muted-foreground">{hit.snippet}</span>
            ) : null}
          </button>
        ))
      ) : (
        <p className="px-2 py-3 text-xs text-muted-foreground">{t.searchEmpty}</p>
      )}
    </div>
  );
}
