import { ui } from '@nodus/contracts';
import { useEffect, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { JUMP_TTL_MS, useFlashStore, useJumpStore } from './jump-store.js';
import { ensureHistoryUntil, hasOlderMessages } from './messages-history.js';
import { fastJumpToMessage, revealMessage } from './scroll-jump.js';
import type { FeedWindowApi } from './use-feed-window.js';

/**
 * Исполнитель прыжка к сообщению (A2/A3/A7, #87; скролл-политика — вердикт
 * 25.09; плавный Telegram-перелёт — #1134):
 * - цель уже видна целиком → ноль скролла, только вспышка;
 * - цель в кэше (в окне или вне окна DOM) → единый плавный 60-fps перелёт
 *   `fastJumpToMessage` (при дальней дистанции — один монтаж окна у цели +
 *   пред-прыжок на `maxDistance` + бархатный доезд и вспышка, без телепорта
 *   и без перемонтирований в полёте);
 * - цель старее загруженного кэша → тихий пакетный бэкфилл `ensureHistoryUntil`
 *   страницами по 100 сообщений с единственным обновлением кэша (экран во
 *   время загрузки стоит неподвижно), затем тот же плавный перелёт.
 */
const BACKFILL_PAGE_LIMIT = 30;

/** Активные пакетные бэкфиллы по nonce запроса (дедуп от повторных рендеров). */
const inflightBackfills = new Set<number>();

export function useJumpResponder(match: {
  conversationId: string;
  threadRootId: string | null;
  itemCount: number;
  /** Прокручиваемый контейнер ленты: viewport MessageScroller либо div ленты
   *  канала (channel-feed). Якоря data-message-id ставит MessageRow. */
  containerRef: RefObject<HTMLElement | null>;
  /** Механика окна ленты: цель в кэше, но вне окна DOM. */
  feedWindow?: FeedWindowApi | null;
  /** Приостановить обработку `JumpTarget`, пока прыжком открытия владеет
   *  `UnreadAnchor` (защита от обгона якоря на тёплом кэше во время `isFetching`, #1611). */
  paused?: boolean;
}): void {
  const queryClient = useQueryClient();
  // Скрытая поверхность (страница под слайдером, dormant-карточка) не потребляет JumpTarget,
  // чтобы открывшаяся сверху карточка мессенджера смогла выполнить прыжок (#1264).
  const surfaceVisible = useSurfaceVisible();
  const target = useJumpStore((s) => s.target);
  const {
    conversationId,
    threadRootId,
    itemCount,
    containerRef,
    feedWindow,
    paused = false,
  } = match;

  useEffect(() => {
    if (!surfaceVisible || paused) return;
    if (!target) return;
    if (target.conversationId !== conversationId) return;
    if ((target.threadRootId ?? null) !== threadRootId) return;
    const consume = (): void => {
      inflightBackfills.delete(target.nonce);
      useJumpStore.getState().consume(target.nonce);
    };
    if (Date.now() - target.requestedAt > JUMP_TTL_MS) {
      consume();
      return;
    }
    if (itemCount === 0) return; // лента грузится — effect перезапустится на данных
    const container = containerRef.current;
    if (!container) return;

    const messageId = target.messageId;
    if (feedWindow) {
      if (
        fastJumpToMessage(container, messageId, feedWindow, {
          align: 'center',
          skipIfVisible: true,
          onDone: () => useFlashStore.getState().flash(messageId),
        })
      ) {
        consume();
        return;
      }
    } else {
      const el = container.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
      if (el instanceof HTMLElement) {
        consume();
        revealMessage(el, container);
        useFlashStore.getState().flash(messageId);
        return;
      }
    }

    // Цели нет в загруженном кэше — тихий пакетный бэкфилл истории по 100
    // сообщений без промежуточных перерисовок ленты.
    if (hasOlderMessages(queryClient, conversationId, threadRootId)) {
      if (inflightBackfills.has(target.nonce)) return;
      inflightBackfills.add(target.nonce);
      const nonce = target.nonce;
      void ensureHistoryUntil(
        queryClient,
        conversationId,
        threadRootId,
        messageId,
        BACKFILL_PAGE_LIMIT,
      ).then((found) => {
        inflightBackfills.delete(nonce);
        // Пока шла загрузка, пользователь мог запросить другой прыжок.
        if (useJumpStore.getState().target?.nonce !== nonce) return;
        if (!found) {
          useJumpStore.getState().consume(nonce);
          toast(ui.chat.jumpNotFound);
        }
        // Если найдено: `ensureHistoryUntil` уже положил страницы в кэш одним
        // `setQueryData` — эффект перезапустится с новым `itemCount` и сделает
        // плавный Telegram-перелёт к цели.
      });
      return;
    }
    consume();
    toast(ui.chat.jumpNotFound);
  }, [
    containerRef,
    conversationId,
    feedWindow,
    itemCount,
    paused,
    queryClient,
    surfaceVisible,
    target,
    threadRootId,
  ]);
}

/** Null-компонент для монтажа хука внутри MessageScrollerProvider лент. */
export function JumpResponder(props: {
  conversationId: string;
  threadRootId: string | null;
  itemCount: number;
  containerRef: RefObject<HTMLElement | null>;
  feedWindow?: FeedWindowApi | null;
  /** Приостановить обработку `JumpTarget` на время якорной фазы открытия (#1611). */
  paused?: boolean;
}): null {
  useJumpResponder(props);
  return null;
}
