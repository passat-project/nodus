import type { ReactNode, RefObject } from 'react';
import { X } from 'lucide-react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge, hasAnyUnread } from '../../chat/priority-count-badge.js';
import { TabUnreadBadge } from '../../chat/tab-unread-badge.js';

export interface MobileTabItem {
  /** Уникальный идентификатор вкладки. */
  id: string;
  /** Подпись вкладки в полосе. */
  label: string;
  /** Красный бейдж непрочитанных (чат/канал). */
  badge?: number;
  /** Единый 4-уровневый счётчик портала (Задачи/Проекты/Корреспонденция, #1416). */
  unread?: UnreadBuckets;
  /** Спокойный числовой счётчик (задачи/проекты сотрудника). */
  count?: number;
  /** Можно ли закрыть вкладку (открытый файл вложения). */
  closable?: boolean;
  /** Колбэк закрытия вкладки. */
  onClose?: () => void;
}

/**
 * Верхняя полоса вкладок мобильного пейджера (`h-12`, 48px, #1283) со скользящим
 * индикатором активной вкладки, счётчиками и закрытием файловых вкладок.
 */
export function MobileTabStrip({
  label,
  tabs,
  activeId,
  stripRef,
  indicatorRef,
  trailing,
  onSelect,
}: {
  label: string;
  tabs: readonly MobileTabItem[];
  activeId: string;
  stripRef: RefObject<HTMLDivElement | null>;
  indicatorRef: RefObject<HTMLSpanElement | null>;
  trailing?: ReactNode;
  onSelect: (tabId: string) => void;
}) {
  return (
    <div className="flex shrink-0 items-center border-b border-border bg-card px-2">
      <div
        ref={stripRef}
        role="tablist"
        aria-label={label}
        data-no-scrollbar
        className="relative flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden"
      >
        {tabs.map((item) => {
          const selected = activeId === item.id;
          return (
            <div key={item.id} className="flex shrink-0 items-center">
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onSelect(item.id)}
                className={cn(
                  'flex h-12 max-w-52 shrink-0 items-center gap-1.5 px-3 text-[15px] font-medium whitespace-nowrap transition-colors',
                  item.closable && 'pr-1.5',
                  selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span className="truncate">{item.label}</span>
                {hasAnyUnread(item.unread) ? (
                  <PriorityCountBadge unread={item.unread} size="xs" />
                ) : item.badge ? (
                  <TabUnreadBadge count={item.badge} />
                ) : null}
                {item.count ? (
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {item.count}
                  </span>
                ) : null}
              </button>
              {item.closable && item.onClose ? (
                <button
                  type="button"
                  data-compact-btn=""
                  aria-label={`${ui.common.close}: ${item.label}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    item.onClose?.();
                  }}
                  className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-accent active:text-foreground"
                >
                  <X className="size-3.5" strokeWidth={2} />
                </button>
              ) : null}
            </div>
          );
        })}
        {/* Скользящий индикатор активной вкладки (интерполируется 1:1 при свайпе) */}
        <span
          ref={indicatorRef}
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 h-0.5 rounded-full bg-primary opacity-0"
        />
      </div>

      {trailing ? <div className="flex shrink-0 items-center gap-0.5 pl-1">{trailing}</div> : null}
    </div>
  );
}
