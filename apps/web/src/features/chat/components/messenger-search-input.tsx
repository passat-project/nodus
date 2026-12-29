import { useEffect, useRef, type RefObject } from 'react';
import { Search, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { UnreadFilterToggle } from './unread-filter-toggle.js';

/**
 * Поле поиска мессенджера с кнопкой «• Новые» и управлением режимом
 * быстрого каталога сотрудников (#1589): фокусировка без ввода текста
 * открывает полный алфавитный список, `Esc` или крестик — возвращает чаты.
 */
export function MessengerSearchInput({
  value,
  placeholder,
  unreadOnly,
  showUnreadToggle = true,
  searchFocused,
  onChange,
  onFocus,
  onDismissSearch,
  onToggleUnreadOnly,
}: {
  value: string;
  placeholder: string;
  unreadOnly: boolean;
  /** Кнопка «• Новые» только при наличии непрочитанных в текущей области (#2000). */
  showUnreadToggle?: boolean;
  searchFocused: boolean;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onDismissSearch?: () => void;
  onToggleUnreadOnly: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const showReset = value.length > 0 || searchFocused;

  function handleResetClick() {
    if (value.length > 0) {
      onChange('');
      inputRef.current?.focus();
      return;
    }
    onDismissSearch?.();
    inputRef.current?.blur();
  }

  return (
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={value}
        onFocus={onFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onChange('');
            onDismissSearch?.();
            inputRef.current?.blur();
          }
        }}
        placeholder={placeholder}
        aria-label={ui.common.search}
        className={cn(
          'h-8 pl-8 text-sm',
          showUnreadToggle ? (showReset ? 'pr-24' : 'pr-[4.75rem]') : showReset ? 'pr-9' : 'pr-3',
        )}
      />
      <div className="absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5">
        {showReset ? (
          <button
            type="button"
            onClick={handleResetClick}
            aria-label={ui.filters.reset}
            className="flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" strokeWidth={1.75} />
          </button>
        ) : null}
        {showUnreadToggle ? (
          <UnreadFilterToggle active={unreadOnly} onToggle={onToggleUnreadOnly} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Закрывает режим фокуса на пустом поиске при клике вне области поиска и списка сотрудников (#1589):
 * надёжнее `onBlur`, который браузеры стреляют до `click` на элементах со скроллом.
 */
export function useOutsideDismiss(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  onDismiss?: () => void,
): void {
  useEffect(() => {
    if (!active || !onDismiss) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && containerRef.current && !containerRef.current.contains(target)) {
        onDismiss?.();
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [containerRef, active, onDismiss]);
}
