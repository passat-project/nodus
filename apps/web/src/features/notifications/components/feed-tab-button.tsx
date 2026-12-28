import { Pencil, Trash2 } from 'lucide-react';
import { ui } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import { cn } from '@nodus/ui/lib/utils';

import type { FeedTab } from '../model/feed-tabs.js';

/**
 * Вкладка-фильтр Центра уведомлений (#189): «Все» — защищена (без ПКМ);
 * системная («Важные», «Упоминания») — только «Скрыть»; кастомная —
 * «Переименовать» и «Удалить».
 */
export function FeedTabButton({
  tab,
  active,
  count,
  onSelect,
  onRename,
  onDelete,
  onHide,
}: {
  tab: FeedTab;
  active: boolean;
  /** Точный счётчик вкладки; `undefined` скрывает бейдж, если полный итог не загружен (история/пагинация, #1967). */
  count?: number;
  onSelect: () => void;
  onRename?: () => void;
  onDelete?: () => void;
  onHide?: () => void;
}) {
  const button = (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      className={cn(
        'h-7 rounded-4xl px-3 text-xs font-medium transition-colors',
        active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60',
      )}
    >
      {tab.label}
      {count !== undefined ? (
        <span className="ml-1.5 font-mono tabular-nums opacity-70">{count}</span>
      ) : null}
    </button>
  );
  if (onRename === undefined && onHide === undefined) return button;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
      <ContextMenuContent>
        {onRename !== undefined ? (
          <ContextMenuItem onSelect={onRename}>
            <Pencil />
            {ui.notifications.tabsRename}
          </ContextMenuItem>
        ) : null}
        {onDelete !== undefined ? (
          <ContextMenuItem onSelect={onDelete} variant="destructive">
            <Trash2 />
            {ui.notifications.tabsDelete}
          </ContextMenuItem>
        ) : null}
        {onHide !== undefined ? (
          <ContextMenuItem onSelect={onHide}>{ui.notifications.tabsHide}</ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
