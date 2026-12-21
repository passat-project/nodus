import { Pin, SlidersHorizontal } from 'lucide-react';
import { ui, type KbSpaceSearchHit, type KbTreeItem } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import {
  KbTreeNodeContextMenu,
  type KbTreeNodeContextMenuProps,
} from './kb-tree-node-context-menu.js';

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
  error = false,
  onRetry,
  hits,
  selectedPageId,
  onSelectPage,
}: {
  searching: boolean;
  error?: boolean;
  onRetry?: () => void;
  hits: readonly KbSpaceSearchHit[];
  selectedPageId: string | null;
  onSelectPage: (pageId: string) => void;
}) {
  return (
    <div className="space-y-1">
      {searching ? (
        <p className="px-2 py-3 text-xs text-muted-foreground">{t.searchSearching}</p>
      ) : error ? (
        <div className="space-y-2 px-2 py-3 text-xs text-muted-foreground">
          <p>{t.searchError}</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="font-medium text-primary underline-offset-2 hover:underline"
            >
              {t.retryLoad}
            </button>
          ) : null}
        </div>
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

/** Секция «Закреплённое» над деревом разделов Базы знаний (вынесена по I5). */
export function KbTreePinnedSection({
  pinned,
  selectedPageId,
  onSelectPage,
  menuActions,
}: {
  pinned: readonly KbTreeItem[];
  selectedPageId: string | null;
  onSelectPage: (pageId: string) => void;
  menuActions: Omit<KbTreeNodeContextMenuProps, 'item' | 'children'>;
}) {
  if (pinned.length === 0) return null;
  return (
    <div className="mb-3">
      <NodeLabel label={t.pinnedSection} className="mb-1 px-2" />
      <div className="space-y-0.5">
        {pinned.map((item) => (
          <KbTreeNodeContextMenu key={`pin-${item.id}`} item={item} {...menuActions}>
            <button
              type="button"
              onClick={() => onSelectPage(item.id)}
              className={cn(
                'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors',
                selectedPageId === item.id
                  ? 'bg-accent font-medium text-foreground'
                  : 'text-foreground/85 hover:bg-accent/50',
              )}
            >
              <span className="flex h-5 shrink-0 items-center">
                <Pin className="size-3.5 text-primary" />
              </span>
              <span className="min-w-0 flex-1 pt-px line-clamp-2 leading-5">{item.title}</span>
            </button>
          </KbTreeNodeContextMenu>
        ))}
      </div>
    </div>
  );
}
