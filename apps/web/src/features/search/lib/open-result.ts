import { useCallback, useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { ui, type FileViewResponse, type SearchHit } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { useViewerStore } from '../../../shared/files/viewer-store.js';
import {
  hasActiveTabRouterAdapter,
  navigateActiveTab,
} from '../../../shared/lib/active-tab-router.js';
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
import {
  beginFileOpenController,
  cancelPendingFileOpen,
  finishFileOpenController,
} from './open-file-source.js';

export { useOpenFileSource } from './open-file-source.js';

/**
 * Открытие результата поиска (#952 Р12, #1833): закрыть окно → карточка в стеке или просмотрщик файла.
 * Сообщение — мессенджер на беседе + существующий `jump-store` (скролл,
 * вспышка 2 с, бэкфилл до 30 страниц); ответ в треде — сначала пристойка
 * треда. Файл — запрашивает подписанную ссылку `/files/:id/view` с проверкой прав
 * и сразу открывает встроенный просмотрщик (для PDF — на найденной странице).
 *
 * Карточка открывается МОСТОМ `openCardViaBridge` — фича не импортирует
 * каркас (направление слоёв app → features → shared, аудит #45).
 */
export function useOpenSearchHit(closeOnPick = true) {
  const close = useSearchStore((state) => state.close);
  const navigate = useNavigate();

  useEffect(() => () => cancelPendingFileOpen(), []);

  return useCallback(
    (hit: SearchHit) => {
      cancelPendingFileOpen();
      if (hit.type === 'file') {
        if (closeOnPick) close();
        const controller = beginFileOpenController();
        const { signal } = controller;
        const initialPage = hit.matchMeta?.page;
        void api<FileViewResponse>(`/files/${hit.id}/view`, { signal })
          .then((data) => {
            if (signal.aborted) return;
            finishFileOpenController(controller);
            useViewerStore.getState().open({
              fileId: data.id,
              name: data.name,
              mime: data.mime,
              size: data.size,
              url: data.url,
              previewKind: data.previewKind,
              pdfUrl: data.pdfUrl ?? null,
              ...(initialPage && initialPage > 1 ? { initialPage } : {}),
            });
          })
          .catch(() => {
            if (signal.aborted) return;
            finishFileOpenController(controller);
            toast.error(ui.search.fileOpenError);
          });
        return;
      }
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
          const navOptions = {
            to: '/company/kb/pages/$pageId',
            params: { pageId: hit.id },
            ...(slug ? { hash: slug } : {}),
          };
          if (hasActiveTabRouterAdapter()) navigateActiveTab(navOptions);
          else void navigate(navOptions);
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
