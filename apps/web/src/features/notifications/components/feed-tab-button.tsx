import { useRef } from 'react';
import { EyeOff, Pencil, Settings2, Trash2 } from 'lucide-react';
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
 * Вкладка-фильтр Центра уведомлений (#189, #2072): «Все» — защищена (без ПКМ);
 * системная («Задачи», «Чаты задач», «Упоминания», «Срочные», «Важные») — «Скрыть»
 * и «Настроить вкладки»; пользовательская — «Настроить» и «Удалить».
 */
export function FeedTabButton({
  tab,
  active,
  count,
  onSelect,
  onEdit,
  onDelete,
  onHide,
  onManageTabs,
}: {
  tab: FeedTab;
  active: boolean;
  /** Точный счётчик вкладки; `undefined` скрывает бейдж, если полный итог не загружен (история/пагинация, #1967). */
  count?: number;
  onSelect: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  onHide?: () => void;
  onManageTabs?: () => void;
}) {
  // Флаг подавления возврата фокуса на вкладку при переходе из ПКМ-меню в поповер управления,
  // иначе `onCloseAutoFocus` контекстного меню перебивает фокус открытого `Popover` и закрывает его.
  const skipFocusRestoreRef = useRef(false);

  const button = (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      className={cn(
        'inline-flex h-[1.8rem] shrink-0 items-center rounded-4xl px-3 optical-center text-xs font-medium whitespace-nowrap transition-colors',
        active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60',
      )}
    >
      {tab.label}
      {count !== undefined ? (
        <span className="ml-1.5 font-mono tabular-nums opacity-70">{count}</span>
      ) : null}
    </button>
  );
  if (onEdit === undefined && onHide === undefined && onManageTabs === undefined) return button;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          if (skipFocusRestoreRef.current) {
            skipFocusRestoreRef.current = false;
            event.preventDefault();
          }
        }}
      >
        {onEdit !== undefined ? (
          <ContextMenuItem onSelect={onEdit}>
            <Pencil />
            {ui.notifications.tabsEdit}
          </ContextMenuItem>
        ) : null}
        {onDelete !== undefined ? (
          <ContextMenuItem onSelect={onDelete} variant="destructive">
            <Trash2 />
            {ui.notifications.tabsDelete}
          </ContextMenuItem>
        ) : null}
        {onHide !== undefined ? (
          <ContextMenuItem onSelect={onHide}>
            <EyeOff />
            {ui.notifications.tabsHide}
          </ContextMenuItem>
        ) : null}
        {onManageTabs !== undefined ? (
          <ContextMenuItem
            onSelect={() => {
              skipFocusRestoreRef.current = true;
              // Открываем поповер на следующем кадре после завершения закрытия ContextMenu.
              requestAnimationFrame(() => onManageTabs());
            }}
          >
            <Settings2 />
            {ui.notifications.tabsManage}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
