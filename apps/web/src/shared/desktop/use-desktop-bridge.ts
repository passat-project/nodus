import { useCallback, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import type {
  OpenLetterEvent,
  OpenProjectEvent,
  OpenTaskEvent,
  OpenUrlEvent,
} from '@nodus/contracts';

import { useChatPrefs } from '../chat/chat-prefs.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { chatConversationUrl } from '../chat/messenger-nav.js';
import { requestMessageJump } from '../chat/jump-store.js';
import { openOrFocusTab } from '../lib/tab-bridge.js';
import {
  bindDesktopShellEvents,
  desktopSetSuppressPopupsOnBusy,
  isDesktopShell,
} from './desktop-bridge.js';
import { sendPopupReply } from './popup-reply.js';

/** Префикс вкладки модуля — первый сегмент пути (`/tasks/123` → `/tasks`). */
export function moduleTabPrefix(url: string): string {
  const first = url.split('?')[0]?.split('/')[1];
  return first ? `/${first}` : '/';
}

/**
 * Хост моста оболочки (монтируется в app-shell рядом с useUnreadTitle):
 * слушает события «оболочка → веб» и сигналит готовность (shellReady —
 * оболочка доставляет отложенный deep link только после него). Открытие
 * письма из попапа (#618) — колбэк app-слоя (стек карточек): shared не
 * импортирует app (направление слоёв).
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
  const navigate = useNavigate();

  const openConversation = useCallback(
    // Вкладки браузерного типа (#1038): своя /chat-вкладка активируется,
    // нет — открывается новая (мост-порт openOrFocusTab). Роутер ведёт МОСТ:
    // navigate по адресу — контроллер запишет переход в активную вкладку.
    // Трэд в событии (попап об ответе в трэде, #300) — окном трэда через
    // deep-link `?thread=`. Сообщение-причина (#1072) — прыжок к нему:
    // лента/тред докрутят и подсветят; пока сообщение за сгибом, квитанция
    // чтения не уходила и счётчик висел. Вкладка по типу беседы сразу в
    // адресе (#1062): попап оболочки и `nodus://chat/<id>` не оставляют
    // пользователя на «Чатах» с пустым левым списком. Тип неизвестен
    // (беседы нет в кэше) — страница выведет его сама после deep-link-поиска.
    (conversationId: string, threadRootId?: string | null, messageId?: string | null) => {
      const conversation = cachedConversation(queryClient, conversationId);
      const url = chatConversationUrl(conversationId, {
        type: conversation?.type,
        threadRootId,
      });
      openOrFocusTab(url, '/chat');
      void navigate({ href: url });
      if (messageId) requestMessageJump(conversationId, messageId, threadRootId ?? null);
    },
    [navigate, queryClient],
  );

  // Ссылка на портал из другой программы (#1126, `nodus://open?url=…`):
  // адрес пришёл маршрутом (оболочка свернула origin), ведёт роутер — во
  // вкладку своего модуля (нет — новая), `?cards=` в адресе раскрывает стек
  // карточек сам (источник истины стека — URL, ADR-0009).
  const openUrl = useCallback(
    ({ url }: OpenUrlEvent) => {
      openOrFocusTab(url, moduleTabPrefix(url));
      void navigate({ href: url });
    },
    [navigate],
  );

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
