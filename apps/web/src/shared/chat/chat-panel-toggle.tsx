import { useCallback, useState } from 'react';
import { Info, Search } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/** Вид правой панели беседы: «О чате» (файлы/вложения) или поиск по сообщениям. */
export type ChatPanelView = 'files' | 'search';

/**
 * Состояние панели «О чате» и вида поиска (#1846; вынесено из
 * `chat-side-panel.tsx` ради I5 ≤ 300 строк).
 *
 * Базовая панель (`open`) и поиск живут раздельно: лупа открывает поиск
 * поверх «О чате» или standalone, не сбрасывая базовое состояние. Отсюда
 * единые переходы для мессенджера и карточек:
 * - «назад» из поиска возвращает к «О чате», если панель была открыта, иначе
 *   закрывает колонку;
 * - крестик закрывает колонку и сбрасывает поиск;
 * - тоггл «О чате» из поиска возвращает к файлам/вложениям;
 * - смена беседы/сущности (`resetKey`) сбрасывает поиск.
 */
export function useChatPanelView({
  open,
  onOpenChange,
  resetKey,
}: {
  /** Базовая панель «О чате» открыта. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Смена ключа (беседа, сотрудник, проект) сбрасывает вид поиска. */
  resetKey?: string | number | null;
}) {
  const effectiveKey = resetKey ?? '__default__';
  const [searchForKey, setSearchForKey] = useState<string | number | null>(null);
  const [prevResetKey, setPrevResetKey] = useState<string | number>(effectiveKey);
  if (prevResetKey !== effectiveKey) {
    setPrevResetKey(effectiveKey);
    if (searchForKey !== effectiveKey) setSearchForKey(null);
  }
  const searchOpen = searchForKey !== null && searchForKey === effectiveKey;
  const openSearch = useCallback(() => setSearchForKey(effectiveKey), [effectiveKey]);
  /** Открыть поиск сразу под целевой ключ (для переключения беседы в split-режиме). */
  const openSearchForKey = useCallback((targetKey: string | number) => {
    setSearchForKey(targetKey);
  }, []);
  const backFromSearch = useCallback(() => setSearchForKey(null), []);
  const close = useCallback(() => {
    setSearchForKey(null);
    // Не дёргаем onOpenChange(false), если базовая панель уже закрыта —
    // иначе закрытие standalone-поиска в карточках помечает prefs dirty.
    if (open) onOpenChange(false);
  }, [onOpenChange, open]);
  const toggle = useCallback(() => {
    if (searchOpen) {
      setSearchForKey(null);
      if (!open) onOpenChange(true);
      return;
    }
    onOpenChange(!open);
  }, [onOpenChange, open, searchOpen]);
  return {
    open,
    view: (searchOpen ? 'search' : 'files') as ChatPanelView,
    visible: open || searchOpen,
    openSearch,
    openSearchForKey,
    backFromSearch,
    close,
    toggle,
  };
}

/** Локальное состояние панели беседы (без внешнего хранилища панели). */
export function useChatSidePanel(resetKey?: string | number | null) {
  const [open, setOpen] = useState(false);
  return useChatPanelView({ open, onOpenChange: setOpen, resetKey });
}

/**
 * Кнопка-лупа поиска по сообщениям беседы рядом с тогглом «О чате» (#1846).
 * В карточках открывает правую панель в виде поиска; в обычном чате лупа
 * живёт в баре беседы (`ConversationBarActions`).
 */
export function ChatSearchToggle({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={ui.chat.searchMessages}
      title={ui.chat.searchMessages}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg p-2 transition-colors hover:bg-accent max-md:size-10',
        active ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Search className="size-4" strokeWidth={1.75} />
    </button>
  );
}

/**
 * Кнопка тоггла панели беседы и вложений — кружок `Info` (#1199: визуально
 * отделена от кнопки разделения вкладок `SquareSplitHorizontal`). При открытой
 * панели уезжает влево: панель занимает её место в баре (вердикт 15.09.2026).
 */
export function ChatPanelToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={ui.chat.panelTitle}
      title={ui.chat.panelTitle}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-lg p-2 transition-colors hover:bg-accent max-md:size-10',
        open ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Info className="size-4" strokeWidth={1.75} />
    </button>
  );
}
