import { useCallback } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { SearchHit } from '@nodus/contracts';

import {
  openCardViaBridge,
  openProjectFolderViaBridge,
  replaceTopMessengerCard,
} from '../../../shared/lib/card-bridge.js';
import {
  stageMessengerConversation,
  stageMessengerThread,
} from '../../../shared/chat/messenger-nav.js';
import { useJumpStore } from '../../../shared/chat/jump-store.js';
import { useSearchStore } from '../model/search-store.js';

/**
 * Открытие результата поиска (#952 Р12): закрыть окно → карточка в стеке.
 * Сообщение — мессенджер на беседе + существующий `jump-store` (скролл,
 * вспышка 2 с, бэкфилл до 30 страниц); ответ в треде — сначала пристойка
 * треда. Нового API контекста нет.
 *
 * Карточка открывается МОСТОМ `openCardViaBridge` — фича не импортирует
 * каркас (направление слоёв app → features → shared, аудит #45).
 */
export function useOpenSearchHit(closeOnPick = true) {
  const close = useSearchStore((state) => state.close);
  const navigate = useNavigate();
  return useCallback(
    (hit: SearchHit) => {
      if (closeOnPick) close();
      switch (hit.type) {
        case 'task':
          openCardViaBridge({ kind: 'task', id: hit.id });
          return;
        case 'letter':
          openCardViaBridge({ kind: 'letter', id: hit.id });
          return;
        case 'project':
          openCardViaBridge({ kind: 'project', id: hit.id });
          return;
        case 'project_node':
          openProjectFolderViaBridge(hit.meta.projectId, hit.id);
          return;
        case 'employee':
          openCardViaBridge({ kind: 'employee', id: hit.id });
          return;
        case 'kb_page': {
          const slug = hit.matchMeta?.headingSlug;
          void navigate({
            to: '/company/kb/pages/$pageId',
            params: { pageId: hit.id },
            ...(slug ? { hash: slug } : {}),
          });
          return;
        }
        case 'message': {
          const { conversationId, messageId, threadRootId } = hit.meta;
          stageMessengerConversation(conversationId);
          useJumpStore.getState().request(conversationId, messageId, threadRootId);
          // Если верхняя карточка — уже мессенджер, подменяем беседу на месте без второго слайдера;
          // иначе пристаиваем threadRootId (включая null для сброса треда) и открываем карточку (#1264).
          if (!replaceTopMessengerCard({ conversationId, threadRootId })) {
            stageMessengerThread(conversationId, threadRootId);
            openCardViaBridge({ kind: 'messenger', id: conversationId });
          }
          return;
        }
      }
    },
    [close, navigate, closeOnPick],
  );
}
