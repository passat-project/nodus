import { Search, X } from 'lucide-react';
import { useMemo } from 'react';
import {
  filterSmartSearch,
  ui,
  type NotificationCategory,
  type NotificationKind,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';

import {
  getCategorySubgroups,
  KINDS_BY_CATEGORY,
  SEARCHABLE_EVENT_KINDS,
} from '../model/tab-event-groups.js';

/**
 * Правая колонка 2-колоночного конструктора вкладки (#2072):
 * строка быстрого поиска по всем ~49 типам событий и список событий активной
 * категории (для объёмных категорий `tasks` и `work_other` — с разбивкой по
 * тематическим подгруппам и быстрым выбором всей подгруппы в 1 клик).
 */
export function TabEditorEventsPane({
  activeCategory,
  selectedKinds,
  searchQuery,
  onSearchChange,
  onToggleKind,
  onToggleKindsBatch,
}: {
  activeCategory: NotificationCategory;
  selectedKinds: readonly NotificationKind[];
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onToggleKind: (kind: NotificationKind) => void;
  onToggleKindsBatch: (batch: readonly NotificationKind[]) => void;
}) {
  const selectedSet = useMemo(() => new Set(selectedKinds), [selectedKinds]);
  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;

  const categoryKinds = KINDS_BY_CATEGORY[activeCategory];
  const allInCategorySelected =
    categoryKinds.length > 0 && categoryKinds.every((kind) => selectedSet.has(kind));

  const subgroups = useMemo(() => getCategorySubgroups(activeCategory), [activeCategory]);
  const categoryDescription = (
    ui.notifications.tabsCategoryDescriptions as Partial<Record<NotificationCategory, string>>
  )[activeCategory];

  const searchResults = useMemo(() => {
    if (!isSearching) return [];
    return filterSmartSearch(
      SEARCHABLE_EVENT_KINDS,
      trimmedQuery,
      (entry) => `${entry.title} ${entry.categoryLabel}`,
    );
  }, [isSearching, trimmedQuery]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Поиск по всем типам событий + быстрый выбор/снятие активной категории */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
            strokeWidth={1.75}
          />
          <Input
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={ui.notifications.tabsEventsSearchPlaceholder}
            aria-label={ui.notifications.tabsEventsSearchPlaceholder}
            className="h-8 pr-8 pl-8 text-sm"
          />
          {isSearching ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={ui.notifications.searchClear}
              onClick={() => onSearchChange('')}
              className="absolute right-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-[0.8rem]" strokeWidth={1.75} />
            </Button>
          ) : null}
        </div>

        {!isSearching ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onToggleKindsBatch(categoryKinds)}
            className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
          >
            {allInCategorySelected
              ? ui.notifications.tabsEventsClearAll
              : ui.notifications.tabsEventsSelectAll}
          </Button>
        ) : null}
      </div>

      {/* Единый прокручиваемый список событий */}
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3.5 py-3">
        {isSearching ? (
          searchResults.length === 0 ? (
            <div className="flex h-full min-h-28 items-center justify-center text-sm text-muted-foreground">
              {ui.notifications.tabsEventsNoMatches}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {searchResults.map((entry) => (
                <label
                  key={entry.kind}
                  className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-accent/50"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Checkbox
                      checked={selectedSet.has(entry.kind)}
                      onCheckedChange={() => onToggleKind(entry.kind)}
                    />
                    <span className="leading-snug text-foreground">{entry.title}</span>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {entry.categoryLabel}
                  </span>
                </label>
              ))}
            </div>
          )
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm font-medium text-foreground">
                {ui.notifications.categoryLabels[activeCategory]}
              </div>
              {categoryDescription ? (
                <p className="text-xs text-muted-foreground">{categoryDescription}</p>
              ) : null}
            </div>

            {subgroups ? (
              <div className="flex flex-col gap-4">
                {subgroups.map((group) => {
                  const allGroupSelected = group.kinds.every((kind) => selectedSet.has(kind));
                  return (
                    <section key={group.id} className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <NodeLabel label={group.label} />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => onToggleKindsBatch(group.kinds)}
                          className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                        >
                          {allGroupSelected
                            ? ui.notifications.tabsEventsClearAll
                            : ui.notifications.tabsEventsSelectAll}
                        </Button>
                      </div>
                      <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 lg:grid-cols-2">
                        {group.kinds.map((kind) => (
                          <label
                            key={kind}
                            className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 text-sm transition-colors hover:bg-accent/50"
                          >
                            <Checkbox
                              checked={selectedSet.has(kind)}
                              onCheckedChange={() => onToggleKind(kind)}
                            />
                            <span className="leading-snug text-foreground">
                              {ui.notifications.kindTitles[kind]}
                            </span>
                          </label>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 lg:grid-cols-2">
                {categoryKinds.map((kind) => (
                  <label
                    key={kind}
                    className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors hover:bg-accent/50"
                  >
                    <Checkbox
                      checked={selectedSet.has(kind)}
                      onCheckedChange={() => onToggleKind(kind)}
                    />
                    <span className="leading-snug text-foreground">
                      {ui.notifications.kindTitles[kind]}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
