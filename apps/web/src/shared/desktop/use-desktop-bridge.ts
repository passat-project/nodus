import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type {
  OpenLetterEvent,
  OpenProjectEvent,
  OpenTaskEvent,
  OpenUrlEvent,
} from '@nodus/contracts';

import { useChatPrefs } from '../chat/chat-prefs.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { chatConversationUrl } from '../chat/messenger-nav.js';
import { openConversationFromPush, openExternalPortalUrl } from '../lib/tab-bridge.js';
import {
  bindDesktopShellEvents,
  desktopSetSuppressPopupsOnBusy,
  isDesktopShell,
} from './desktop-bridge.js';
import { sendPopupReply } from './popup-reply.js';

/**
 * Хост моста оболочки (монтируется в `DesktopWorkspaceShell` / `AppShell`):
 * слушает события «оболочка → веб» и сигналит готовность. По В2/В3 (#1992)
 * клик по пушу сообщения и внешние ссылки `nodus://open` НЕ создают лишних
 * вкладок — делегируются в `openConversationFromPush` / `openExternalPortalUrl`.
 */
export function useDesktopBridge(handlers: {
  /** Клик по попапу карточки (письмо/задача/проект, #618, #1416). */
  onOpenCard?: (ref: { kind: 'letter' | 'task' | 'project'; id: string }) => void;
  /** Клик по попапу «Поступило письмо»: открыть карточку письма. */
  onOpenLetter?: (payload: OpenLetterEvent) => void;
  /** Клик по попапу задачи (#1416): открыть карточку задачи. */
  onOpenTask?: (payload: OpenTaskEvent) => void;
  /** Клик по попапу проекта (#1416): открыть карточку проекта. */
  onOpenProject?: (payload: OpenProjectEvent) => void;
}): void {
  const queryClient = useQueryClient();

  const openConversation = useCallback(
    // По В2 (#1992) новая вкладка не создаётся: если этот чат уже открыт на
    // какой-то вкладке — переключаемся на неё; иначе открываем слайдером поверх
    // текущей вкладки (или переключаем чат, если активная вкладка уже `/chat*`).
    (conversationId: string, threadRootId?: string | null, messageId?: string | null) => {
      const conversation = cachedConversation(queryClient, conversationId);
      const url = chatConversationUrl(conversationId, {
        type: conversation?.type,
        threadRootId,
      });
      openConversationFromPush({
        conversationId,
        url,
        threadRootId: threadRootId ?? null,
        messageId: messageId ?? null,
      });
    },
    [queryClient],
  );

  // По В3 (#1992) внешняя ссылка `nodus://open?url=…` открывается в текущей
  // активной вкладке (карточка — поверх неё, раздел — в ней), не плодя вкладок.
  const openUrl = useCallback(({ url }: OpenUrlEvent) => {
    openExternalPortalUrl(url);
  }, []);

  const { onOpenCard, onOpenLetter, onOpenTask, onOpenProject } = handlers;
  const suppressPopupsOnScreenBusy = useChatPrefs((s) => s.suppressPopupsOnScreenBusy);

  // Синхронизируем с оболочкой тумблер скрытия попапов при демонстрации/записи экрана (#1844).
  useEffect(() => {
    if (!isDesktopShell()) return;
    void desktopSetSuppressPopupsOnBusy(suppressPopupsOnScreenBusy).catch(() => undefined);
  }, [suppressPopupsOnScreenBusy]);

  useEffect(() => {
    if (!isDesktopShell()) return;
    return bindDesktopShellEvents({
      // Быстрый ответ из попапа (#1077): в тред сообщения или обсуждение
      // поста канала, как из интерфейса; сбой — открыть место ответа, чтобы
      // пользователь повторил в композере.
      onPopupReply: (event) =>
        void sendPopupReply(queryClient, event, (conversationId, threadRootId) =>
          openConversation(conversationId, threadRootId),
        ),
      // «Открыть» из попапа и deep link nodus://chat/<id>; трэд — окном трэда;
      // messageId попапа — прыжок к сообщению-причине (#1072).
      onOpenConversation: ({ conversationId, threadRootId, messageId }) =>
        openConversation(conversationId, threadRootId ?? null, messageId ?? null),
      // Клик по попапу карточки (письмо/задача/проект, #618, #1416):
      // открывается поверх текущего раздела в стеке карточек.
      onOpenLetter: (p) => {
        onOpenLetter?.(p);
        onOpenCard?.({ kind: 'letter', id: p.letterId });
      },
      onOpenTask: (p) => {
        onOpenTask?.(p);
        onOpenCard?.({ kind: 'task', id: p.taskId });
      },
      onOpenProject: (p) => {
        onOpenProject?.(p);
        onOpenCard?.({ kind: 'project', id: p.projectId });
      },
      onOpenUrl: openUrl,
    });
  }, [queryClient, openConversation, openUrl, onOpenCard, onOpenLetter, onOpenTask, onOpenProject]);
}
