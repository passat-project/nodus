import { useEffect, useLayoutEffect, useRef } from 'react';
import { useRouter } from '@tanstack/react-router';

import { startNotificationsSession } from '../../features/notifications/model/notifications-session.js';
import { startSearchSession } from '../../features/search/model/search-session.js';
import { startAttentionTracking } from '../../shared/attention/attention-store.js';
import { startModalLayerTracking } from '../../shared/attention/modal-layers.js';
import { startChatDraftsSession } from '../../shared/chat/chat-drafts-session.js';
import {
  stageMessengerConversation,
  stageMessengerNavigation,
  stageMessengerThread,
} from '../../shared/chat/messenger-nav.js';
import {
  registerActiveTabRouterAdapter,
  type ActiveTabRouterHandle,
} from '../../shared/lib/active-tab-router.js';
import { syncExistingWebPush } from '../../shared/lib/web-push.js';
import { startPreferencesSync } from '../../shared/preferences/ui-prefs-sync.js';
import { startViewsSession } from '../../shared/views/views-session.js';
import type { CardRef } from './card-stack.js';
import { startLayoutJitterLogger } from './layout-jitter-logger.js';
import { startModuleWarmup } from './module-warmup.js';
import type { SourceRect } from './slider-panel.js';

/** Стабильный пустой объект search для `useSyncExternalStore` (#1992). */
const EMPTY_SEARCH: Record<string, unknown> = Object.freeze({});

/**
 * Регистрирует корневой браузерный `router` в `active-tab-router` (#1992),
 * чтобы общие компоненты (`NodeRail`, `RightRail`, поиск, уведомления, ассистент,
 * контур) работали единообразно в браузере и десктопе.
 */
export function useRegisterBrowserActiveTabAdapter(params: {
  cardStack: readonly CardRef[];
  openCard: (ref: CardRef, sourceRect?: SourceRect) => void;
  openCards: (refs: readonly CardRef[]) => void;
  replaceTopCard: (ref: CardRef) => void;
}): void {
  const router = useRouter();
  const { cardStack, openCard, openCards, replaceTopCard } = params;
  const cardStackRef = useRef(cardStack);
  cardStackRef.current = cardStack;

  useLayoutEffect(
    () =>
      registerActiveTabRouterAdapter({
        getRouter: () => router as unknown as ActiveTabRouterHandle,
        getLocation: () => {
          const loc = router.state.location;
          const search = loc.search as Record<string, unknown> | undefined;
          return {
            pathname: loc.pathname,
            searchStr: loc.searchStr,
            search: search && Object.keys(search).length > 0 ? search : EMPTY_SEARCH,
            hash: loc.hash ?? '',
          };
        },
        subscribe: (listener) => router.subscribe('onResolved', listener),
        navigate: (opts) => void router.navigate(opts as never),
        openCard: (ref, rect) => openCard(ref as CardRef, rect),
        openCards: (refs) => openCards(refs as readonly CardRef[]),
        replaceTopCard: (ref) => replaceTopCard(ref as CardRef),
        openMessengerCard: (conversationId, threadRootId) => {
          const stack = cardStackRef.current;
          const top = stack[stack.length - 1];
          if (top?.kind === 'messenger') {
            stageMessengerThread(conversationId, threadRootId ?? null);
            stageMessengerNavigation(conversationId, threadRootId ?? null);
            replaceTopCard({ kind: 'messenger', id: conversationId });
            return;
          }
          stageMessengerConversation(conversationId);
          stageMessengerThread(conversationId, threadRootId ?? null);
          openCard({ kind: 'messenger', id: conversationId });
        },
        back: () => router.history.back(),
        forward: () => router.history.forward(),
      }),
    [router, openCard, openCards, replaceTopCard],
  );
}

/**
 * Стартовые фоновые службы сессии оболочки (jitter-логгер, модель внимания,
 * реестр модальных слоёв, per-user сторы и фоновый прогрев чанков).
 */
export function useAppShellSessionEffects(): void {
  useEffect(() => {
    const stopJitter = startLayoutJitterLogger();
    const stopAttention = startAttentionTracking();
    const stopModalLayers = startModalLayerTracking();
    const stopPreferences = startPreferencesSync();
    startChatDraftsSession();
    startViewsSession();
    startSearchSession();
    startNotificationsSession();
    void startModuleWarmup();
    void syncExistingWebPush();
    return () => {
      stopJitter();
      stopAttention();
      stopModalLayers();
      stopPreferences();
    };
  }, []);
}
