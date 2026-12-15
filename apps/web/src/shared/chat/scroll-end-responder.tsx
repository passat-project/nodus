import { useEffect, useRef, type RefObject } from 'react';
import { useMessageScroller } from '@nodus/ui/components/message-scroller';

import { isFeedAppendAnimating } from './feed-enter-motion.js';
import { fastJumpToEnd } from './scroll-jump.js';
import { useScrollEndStore } from './scroll-end-store.js';
import type { FeedWindowApi } from './use-feed-window.js';

/** ВНУТРИ MessageScrollerProvider: по запросу композера (своя отправка,
 *  пересылка в эту ленту) докручивает ленту до конца — новое сообщение видно
 *  с любой позиции скролла (вердикт 24.09, модель Telegram). Поведение — из
 *  запроса: одиночная отправка плавная, серия — мгновенная (раунд 3).
 *  В лентах с окном (`feedWindow`) перелёт из глубины истории идёт через
 *  `fastJumpToEnd`: хвост монтируется один раз и доезжает плавно без рывков. */
export function ScrollEndResponder({
  scope,
  viewportRef,
  feedWindow,
}: {
  scope: string;
  viewportRef?: RefObject<HTMLElement | null>;
  feedWindow?: FeedWindowApi | null;
}) {
  const { scrollToEnd } = useMessageScroller();
  const request = useScrollEndStore((s) => s.requests[scope]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return undefined;
    }
    if (!request) return undefined;
    const raf = requestAnimationFrame(() => {
      const viewport = viewportRef?.current;
      // Если плавный подъём нового сообщения уже ведёт `animateFeedAppend` (#1525),
      // не перехватываем прокрутку дублирующим `fastJumpToEnd` / `smoothScrollTop`.
      if (viewport && isFeedAppendAnimating(viewport)) return;
      if (viewport && feedWindow) {
        fastJumpToEnd(viewport, feedWindow, request.behavior);
      } else {
        scrollToEnd({ behavior: request.behavior });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [feedWindow, request, scrollToEnd, viewportRef]);
  return null;
}
