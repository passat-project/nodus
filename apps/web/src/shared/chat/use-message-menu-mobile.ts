import type { ChatMessage } from '@nodus/contracts';

import { useMobileMessageMenu } from './mobile-message-sheet.js';
import { isSystemLogKind } from './system-log-collapse.js';
import { useMobileMessageGestures } from './use-mobile-message-gestures.js';

/**
 * Единый мобильный контроллер для `MessageMenu` (#1283, #1619):
 * объединяет long-press шторку действий, двойной тап быстрой реакции `👍`,
 * 60fps свайп влево для ответа и маршрутизацию `onDoubleClick` (мобильный vs десктоп).
 */
export function useMessageMenuMobile({
  message,
  selectionActive,
  replyMode,
  variant,
  captureSelection,
  onOpenThread,
  onReply,
}: {
  message: ChatMessage;
  selectionActive: boolean;
  replyMode: 'quote' | 'thread';
  variant?: 'source-window';
  captureSelection: () => void;
  onOpenThread?: (rootId: string) => void;
  onReply: () => void;
}) {
  const mobileMenu = useMobileMessageMenu(captureSelection);
  const confirmedMessage =
    !selectionActive &&
    !isSystemLogKind(message) &&
    message.seq > 0 &&
    !message.deletedAt &&
    variant !== 'source-window';
  const canMobileReact = mobileMenu.enabled && confirmedMessage;
  const canMobileSwipeReply =
    mobileMenu.enabled &&
    confirmedMessage &&
    (replyMode === 'thread' ? Boolean(onOpenThread) : true);

  const mobileGestures = useMobileMessageGestures({
    enabled: mobileMenu.enabled,
    message,
    canReact: canMobileReact,
    canSwipeReply: canMobileSwipeReply,
    onSwipeReply: () => {
      if (replyMode === 'thread') {
        onOpenThread?.(message.threadRootId ?? message.id);
      } else {
        onReply();
      }
    },
    longPress: mobileMenu.triggerProps,
  });

  /**
   * Двойной клик по пузырю:
   * - на мобильном/сенсорном экране (#1619) ставит или снимает быструю реакцию `👍`;
   * - на десктопе (#132 р.2) вызывает «Ответить» (по тексту — нативное выделение слова).
   */
  function handleDoubleClick(event: React.MouseEvent) {
    if (mobileMenu.enabled) {
      mobileGestures.onMobileDoubleClick(event);
      return;
    }
    const target = event.target as HTMLElement | null;
    if (replyMode === 'thread' || selectionActive || isSystemLogKind(message) || !target?.closest) {
      return;
    }
    if (
      target.closest(
        '[data-slot="message-text"], button, a, input, textarea, [contenteditable="true"]',
      )
    ) {
      return;
    }
    onReply();
  }

  return {
    mobileMenu,
    mobileGestures,
    canMobileSwipeReply,
    handleDoubleClick,
  };
}
