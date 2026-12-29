import { Plus, Search, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { openTaskCreate } from '../../../../shared/tasks/task-create-store.js';
import { UnreadFilterToggle } from '../unread-filter-toggle.js';

/** Полоса поиска и фильтра «• Новые» вкладок «Задачи»/«Письма» проекта (#1510, #2000). */
export function ProjectEntityListToolbar({
  kind,
  isVirtual,
  projectId,
  query,
  onQueryChange,
  searchPlaceholder,
  showUnreadToggle,
  unreadOnly,
  onToggleUnreadOnly,
}: {
  kind: 'task' | 'letter';
  isVirtual: boolean;
  projectId: string;
  query: string;
  onQueryChange: (value: string) => void;
  searchPlaceholder: string;
  showUnreadToggle: boolean;
  unreadOnly: boolean;
  onToggleUnreadOnly: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b border-border/60 px-3 py-2">
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label={ui.common.search}
          className={cn(
            'h-8 pl-8 text-sm',
            showUnreadToggle ? (query ? 'pr-24' : 'pr-[4.75rem]') : query ? 'pr-9' : 'pr-3',
          )}
        />
        <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
          {query ? (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              aria-label={ui.filters.reset}
              className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" strokeWidth={1.75} />
            </button>
          ) : null}
          {showUnreadToggle ? (
            <UnreadFilterToggle active={unreadOnly} onToggle={() => onToggleUnreadOnly()} />
          ) : null}
        </div>
      </div>
      {kind === 'task' ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={ui.tasks.createTask}
          title={ui.tasks.createTask}
          onClick={() => openTaskCreate(isVirtual ? {} : { projectId })}
          className="shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Plus className="size-4" strokeWidth={1.75} />
        </Button>
      ) : null}
    </div>
  );
}
