import { useRef, type ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import { feedEnterAnimationClass, getMessageEnterKind } from './feed-enter-motion.js';
import { useFlashStore } from './jump-store.js';

/**
 * Строка сообщения ленты (#87): единая обёртка для всех хостов — якорь
 * data-message-id (DOM-прыжок лент без MessageScroller), подписка на вспышку
 * (jump-store → .message-flash, css-утилита globals), плавный вход нового
 * сообщения (#1525), affordance мультивыбора.
 * Выделение — ТОЛЬКО ЦВЕТОМ (#151, вердикт владельца 29.09: анимация сдвига
 * пузырей и кружки-чекбоксы убраны — у пилотов лагал сам процесс выделения):
 * строка красится глобальным CSS по `[data-selected]` (globals.css, тинт
 * bubble-content/post-surface), никакого reflow-перехода каждого пузыря.
 * Клик по строке в режиме селекта перехватывается в CAPTURE-фазе: внутренние
 * интерактивы пузыря (лайтбокс, ссылки, реакции) не срабатывают — канон
 * tdesktop (клик по сообщению переключает отметку).
 */
export function MessageRow({
  messageId,
  selectionKey,
  enterKey,
  selectable = false,
  selected = false,
  onToggle,
  className,
  children,
}: {
  messageId: string;
  /** Ключ селекта (clientMessageId, #243): стабилен через замену темпа
   *  серверной записью; рамочное выделение матчит строки по нему. */
  selectionKey?: string;
  /** Стабильный ключ сообщения (`stableMessageKey`, #1525) для анимации входа. */
  enterKey?: string;
  selectable?: boolean;
  selected?: boolean;
  onToggle?: (shiftKey: boolean) => void;
  /** Дополнительные классы обёртки строки (например, потолок ширины поста канала #1295). */
  className?: string;
  children: ReactNode;
}) {
  const flashing = useFlashStore((s) => s.messageId === messageId);
  const enterClass = feedEnterAnimationClass(getMessageEnterKind(enterKey));
  const rowRef = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={rowRef}
      data-message-id={messageId}
      data-message-key={selectionKey}
      data-selected={selectable ? selected : undefined}
      className={cn(
        'relative min-w-0 rounded-lg',
        enterClass,
        flashing && 'message-flash',
        selectable && 'cursor-pointer select-none',
        className,
      )}
      onClickCapture={
        selectable
          ? (event) => {
              // Клик по оверлей-слою (контекстное меню, поповеры) строкой НЕ
              // является: их контент порталится в body — это React-потомок
              // строки, но НЕ DOM-потомок, а React всплывает через дерево.
              // Баг мультивыбора (фидбек 10.10): глотатель съедал клики по
              // командам ПКМ-меню и вместо действия снимал выделение.
              if (!rowRef.current?.contains(event.target as Node)) return;
              event.preventDefault();
              event.stopPropagation();
              onToggle?.(event.shiftKey);
            }
          : undefined
      }
    >
      {children}
    </div>
  );
}
