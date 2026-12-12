import { useEffect, type RefObject } from 'react';

import { useModalLayerCovered } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { acquireOpenThread } from './open-thread.js';
import { isAtBottom } from './use-incoming-follow.js';

/**
 * Хост окна треда (ThreadPane, #1072): открытое окно ИМЕННО этого треда —
 * область тишины для ответов в нём (гейт попапов/тостов). Видимость
 * поверхности и модальный слой — те же оси, что у useConversationHost
 * (#770/#809): накрытая карточка тред «не открывает».
 * Позиция скролла (#1460): при прокрутке ленты треда вверх выше зоны
 * автодогона уведомления о новых ответах приходят.
 */
export function useThreadHost(
  conversationId: string,
  threadRootId: string,
  viewportRef?: RefObject<HTMLElement | null>,
): void {
  const surfaceVisible = useSurfaceVisible();
  const covered = useModalLayerCovered();
  useEffect(() => {
    if (!surfaceVisible || covered) return undefined;
    if (!viewportRef) return acquireOpenThread(conversationId, threadRootId);
    return acquireOpenThread(conversationId, threadRootId, {
      isAtBottom: () => {
        const viewport = viewportRef.current;
        return viewport ? isAtBottom(viewport) : true;
      },
    });
  }, [conversationId, threadRootId, surfaceVisible, covered, viewportRef]);
}
