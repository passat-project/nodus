import { useCallback } from 'react';
import { useRouter } from '@tanstack/react-router';
import type { SearchFileHit } from '@nodus/contracts';

import { openCardViaBridge, replaceTopMessengerCard } from '../../../shared/lib/card-bridge.js';
import {
  stageMessengerConversation,
  stageMessengerThread,
} from '../../../shared/chat/messenger-nav.js';
import { useJumpStore } from '../../../shared/chat/jump-store.js';
import { useSearchStore } from '../model/search-store.js';

/**
 * Переход к родительской сущности файла (письмо, задача, сообщение чата или статья БЗ, #1833).
 * Вынесен из `open-result.ts` в отдельный модуль по правилу I5 (одна ответственность).
 */
export function useOpenFileSource(closeOnPick = true) {
  const close = useSearchStore((state) => state.close);
  // `warn: false` избегает шума в unit-тестах SearchCommand без `<RouterProvider>`.
  const router = useRouter({ warn: false });
  return useCallback(
    (hit: SearchFileHit) => {
      const { contextType, contextId, conversationId, threadRootId } = hit.meta;
      if (!contextType || !contextId) return;
      if (closeOnPick) close();
      switch (contextType) {
        case 'task':
          openCardViaBridge({ kind: 'task', id: contextId });
          return;
        case 'letter':
          openCardViaBridge({ kind: 'letter', id: contextId });
          return;
        case 'kb_page':
          void router?.navigate({ to: '/company/kb/pages/$pageId', params: { pageId: contextId } });
          return;
        case 'message': {
          if (!conversationId) return;
          const rootId = threadRootId ?? null;
          stageMessengerConversation(conversationId);
          useJumpStore.getState().request(conversationId, contextId, rootId);
          if (!replaceTopMessengerCard({ conversationId, threadRootId: rootId })) {
            stageMessengerThread(conversationId, rootId);
            openCardViaBridge({ kind: 'messenger', id: conversationId });
          }
          return;
        }
      }
    },
    [close, router, closeOnPick],
  );
}
