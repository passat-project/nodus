import { useEffect, useRef, useState } from 'react';
import type { TaskDetail } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ChatSearchPanel } from '../../../shared/chat/chat-search-panel.js';
import {
  consumeEscape,
  hasOpenPopperLayer,
  isEscapePassthrough,
  queryVisibleDialogs,
} from '../../../shared/lib/overlay-layers.js';
import { DRAWER_WIDTH_TRANSITION } from '../../../shared/ui/panel/drawer-motion.js';
import { TaskAboutDrawer } from './task-about-drawer.js';

/**
 * Выдвижная обёртка правой колонки карточки задачи («О задаче» и поиск по сообщениям, #1964).
 * В режиме поиска рендерит `ChatSearchPanel` с шапкой `h-10` вровень с полосой вкладок,
 * скрывая `TaskAboutDrawer` без размонтирования ради мгновенного возврата «назад».
 */
export function TaskAboutSlot({
  open,
  mounted,
  animateWidth,
  width,
  task,
  conversationId = null,
  view = 'files',
  overFiles = false,
  onSearchBack,
  onJumpToChat,
  onClose,
}: {
  open: boolean;
  mounted: boolean;
  animateWidth: boolean;
  width: number;
  task: TaskDetail;
  /** Идентификатор беседы задачи для поиска по сообщениям (#1964). */
  conversationId?: string | null;
  /** Режим правой колонки: `files` («О задаче») или `search` (поиск по сообщениям). */
  view?: 'files' | 'search';
  /** Открыт ли поиск поверх базовой панели «О задаче» (кнопка «назад» вместо крестика). */
  overFiles?: boolean;
  /** Возврат из поиска к панели «О задаче». */
  onSearchBack?: () => void;
  onJumpToChat?: () => void;
  onClose: () => void;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const searchActive = open && view === 'search' && Boolean(conversationId);
  const [searchMounted, setSearchMounted] = useState(searchActive);
  useEffect(() => {
    if (searchActive) setSearchMounted(true);
  }, [searchActive]);

  // Закрытие поиска по Escape вне поля ввода (канон «один Escape = один слой», #1569).
  useEffect(() => {
    if (!searchActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (hasOpenPopperLayer()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select')) return;
      const dialogs = queryVisibleDialogs();
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = slotRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      event.preventDefault();
      consumeEscape(event);
      if (overFiles && onSearchBack) onSearchBack();
      else onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [searchActive, overFiles, onSearchBack, onClose]);

  return (
    <div
      ref={slotRef}
      aria-hidden={!open}
      inert={!open}
      className={cn('h-full shrink-0 overflow-hidden', animateWidth && DRAWER_WIDTH_TRANSITION)}
      style={{ width: open ? width : 0 }}
    >
      <div className="h-full" style={{ width }}>
        {mounted ? (
          <>
            <div className={cn('h-full', searchActive && 'hidden')}>
              <TaskAboutDrawer
                key={task.id}
                task={task}
                open={open && !searchActive}
                onJumpToChat={onJumpToChat}
                onClose={onClose}
              />
            </div>
            {conversationId && searchMounted ? (
              <ChatSearchPanel
                conversationId={conversationId}
                isFavorites={false}
                active={searchActive}
                overFiles={overFiles}
                onBack={onSearchBack ?? onClose}
                onClose={onClose}
                onAfterJump={onJumpToChat}
                headerClass="h-10"
                className={cn('border-l border-border bg-card', !searchActive && 'hidden')}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
