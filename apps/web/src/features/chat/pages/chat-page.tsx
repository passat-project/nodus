import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useEffect } from 'react';

import { stripExitGuardFlags } from '../../../app/shell/mobile-history-stack.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { cachedConversation, useConversationById } from '../../../shared/chat/chat-queries.js';
import { conversationTitle } from '../../../shared/chat/conversations.js';
import { requestMessageJump } from '../../../shared/chat/jump-store.js';
import { messengerTabForType, resolveChatTab } from '../../../shared/chat/messenger-nav.js';
import { isMobileViewport, useIsMobile } from '../../../shared/lib/use-mobile.js';
import { MessengerBody, type ChatTab } from '../components/messenger-body.js';
import { setPortalTabTitle } from '../../../shared/lib/tab-bridge.js';
import { useTabId } from '../../../shared/lib/tab-context.js';
import { ui } from '@nodus/contracts';
import {
  cleanChatLayerState,
  currentChatHistoryState,
  popWithProjectDrill,
  selectSearch,
  targetSearch,
} from './chat-page-nav.js';

/**
 * Мессенджер — маршрутная обёртка над ЕДИНЫМ телом `MessengerBody` (то же
 * тело рендерит полноэкранная карточка `messenger:<id>` стека — план
 * `docs/mvp/archive/messenger-fullscreen-plan.md`, ноль дублей). Страница владеет
 * состоянием через маршрут: беседа — параметр `/chat/$conversationId`,
 * вкладки «Чаты» / «Чаты задач» / «Настройка» — в топбаре шелла по канону
 * каркаса (search `?tab=`), тред — search `?thread=` (deep-link).
 *
 * Вкладка — по типу открытой беседы, когда `?tab=` не задан (#1062): прямо
 * ссылка/pопап оболочки на чат задачи открывают «Чаты задач и писем», а адрес
 * нормализуется (`replace`) — открытая беседа всегда в списке своей вкладки.
 */
export function ChatPage() {
  const { conversationId } = useParams({ strict: false }) as { conversationId?: string };
  const search = useSearch({ strict: false }) as {
    thread?: string;
    tab?: string;
    message?: string;
    project?: string;
  };
  const isMobile = useIsMobile();
  const conversation = useConversationById(conversationId);
  const tab: ChatTab = resolveChatTab(
    search.tab,
    conversation?.type,
    conversation?.project !== null,
  );
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Нормализация адреса deep-link: `?tab=` не передан — вкладка следует типу
  // беседы (`tasks` / `letters` / `projects`), ручной `?tab=` не перебивается.
  useEffect(() => {
    if (!conversationId || search.tab !== undefined || !conversation) return;
    const expected = messengerTabForType(conversation.type, conversation.project !== null);
    if (expected === 'chats') return;
    void navigate({
      to: '/chat/$conversationId',
      params: { conversationId },
      search: (prev) => ({ ...prev, tab: expected }),
      state: (prev) => prev,
      replace: true,
    });
  }, [conversation, conversationId, navigate, search.tab]);

  // Deep-link к сообщению (#863): ссылка из описания задачи открывает беседу
  // (и тред, если он есть в адресе) и подсвечивает сообщение. Параметр
  // одноразовый — снимаем replace'ом, иначе смена треда или беседы тянула бы
  // прыжок к чужому сообщению.
  useEffect(() => {
    if (!conversationId || !search.message) return;
    requestMessageJump(conversationId, search.message, search.thread ?? null);
    void navigate({
      to: '/chat/$conversationId',
      params: { conversationId },
      search: (prev) => ({ ...prev, message: undefined }),
      state: (prev) => prev,
      replace: true,
    });
  }, [conversationId, navigate, search.message, search.thread]);

  // Заголовок вкладки портала (#1038 фаза C): «Чат·Имя» — сессионный
  // кастом АКТИВНОЙ вкладки; deep-link беседа не в первой странице списка
  // находится лукапом `useConversationById` и дописывается в тот же кэш —
  // заголовок догонит. Уход со страницы чата (cleanup) снимает заголовок:
  // unmount случается только при уходе с маршрута беседы, а активной тогда
  // остаётся вкладка этой беседы или вкладка БЕЗ заголовка (свой ставит лишь
  // чат, а его вкладка осталась бы смонтированной — unmount не случился бы).
  // Заголовок вкладки оболочки для открытого чата (#1992): cleanup не сбрасывает
  // `title`, потому что в `<Activity mode="hidden">` он вызывается при переключении
  // на другую вкладку — иначе неактивная вкладка теряет название беседы. При реальном
  // уходе с маршрута `/chat/:id` внутри этой же вкладки `withCurrentUrl` сбрасывает `title`.
  const tabId = useTabId();
  const meId = useAuthStore((s) => s.user?.id);
  const tabTitle = conversation
    ? ui.desktop.chatTabTitle.replace('{name}', conversationTitle(conversation, meId))
    : undefined;
  useEffect(() => {
    if (!isDesktopShell()) return;
    if (tabTitle) {
      setPortalTabTitle(tabId, tabTitle);
    } else if (!conversationId) {
      setPortalTabTitle(tabId, undefined);
    }
  }, [conversationId, tabId, tabTitle]);

  const goToListReplace = () =>
    void navigate({
      to: '/chat',
      search: (p) => ({ ...p, thread: undefined, project: undefined, message: undefined }),
      replace: true,
    });

  return (
    <MessengerBody
      tab={tab}
      conversationId={conversationId}
      selectedProjectId={isMobile ? (search.project ?? null) : undefined}
      initialProjectId={!isMobile ? (search.project ?? null) : undefined}
      onDesktopSelectProject={
        !isMobile
          ? (projectId) => {
              // Снимаем устаревший `conversationId` из URL, чтобы при переключении
              // проекта в списке «Проекты» не залипал заголовок вкладки и повторная
              // пересылка в прежнюю задачу не попадала в тот же URL (#2052).
              if (!conversationId && !search.project) return;
              void navigate({
                to: '/chat',
                search: (prev) => ({
                  ...prev,
                  tab: 'projects',
                  project: projectId,
                  thread: undefined,
                  message: undefined,
                }),
                replace: true,
              });
            }
          : undefined
      }
      onClearStaleProjectId={
        isMobile
          ? () =>
              void navigate({
                to: '/chat',
                search: (prev) => ({ ...prev, project: undefined }),
                state: (prev) => prev,
                replace: true,
              })
          : undefined
      }
      onSelectProjectId={
        isMobile
          ? (projectId) => {
              if (projectId) {
                void navigate({
                  to: '/chat',
                  search: (prev) => ({
                    ...prev,
                    tab: 'projects',
                    project: projectId,
                    thread: undefined,
                  }),
                  state: (prev) => ({ ...cleanChatLayerState(prev), nodusMobileProject: true }),
                });
                return;
              }
              const state = currentChatHistoryState();
              if (state?.nodusMobileProject && !state.nodusOverlay) {
                popWithProjectDrill(state);
                return;
              }
              void navigate({
                to: '/chat',
                search: (prev) => ({
                  ...prev,
                  tab: 'projects',
                  project: undefined,
                  thread: undefined,
                }),
                replace: true,
              });
            }
          : undefined
      }
      onSelectConversation={(id, type) => {
        const cached = cachedConversation(queryClient, id);
        const resolved = type ?? cached?.type;
        const hasProject = cached ? cached.project !== null : undefined;
        const mobile = isMobileViewport();
        void navigate({
          to: '/chat/$conversationId',
          params: { conversationId: id },
          search: (prev) => selectSearch(prev as Record<string, unknown>, resolved, hasProject),
          ...(mobile
            ? {
                state: (prev) => ({
                  ...cleanChatLayerState(prev),
                  nodusMobileChat: true,
                }),
              }
            : {}),
        });
      }}
      // Внутренняя навигация мессенджера (вердикт 25.09): переход к беседе
      // источника пересылки с тредом — ОДИН navigate (последовательность
      // onSelect+openThread писала в params устаревший conversationId).
      // Вкладка целевой беседы (#1062, #456): тип и привязка к проекту из кэша,
      // иначе их выведет эффект нормализации страницы после разрешения.
      onOpenConversation={(id, threadRootId) => {
        const cached = cachedConversation(queryClient, id);
        const type = cached?.type;
        const hasProject = cached ? cached.project !== null : undefined;
        const mobile = isMobileViewport();
        void navigate({
          to: '/chat/$conversationId',
          params: { conversationId: id },
          search: (prev) => ({
            ...targetSearch(prev as Record<string, unknown>, type, hasProject),
            thread: threadRootId ?? undefined,
          }),
          ...(mobile
            ? {
                state: (prev) => ({
                  ...cleanChatLayerState(prev),
                  nodusMobileChat: true,
                }),
              }
            : {}),
        });
      }}
      onBackToList={() => {
        if (isMobileViewport()) {
          const state = currentChatHistoryState();
          if (state?.nodusMobileChat && !state.nodusMobileThread && !state.nodusOverlay) {
            popWithProjectDrill(state);
            return;
          }
          goToListReplace();
          return;
        }
        void navigate({ to: '/chat', search: (p) => ({ ...p, thread: undefined }) });
      }}
      onConversationRemoved={goToListReplace}
      onTabChange={(nextTab) => {
        const mobile = isMobileViewport();
        void navigate({
          to: '/chat',
          search: (prev) => ({
            ...prev,
            tab: nextTab === 'chats' ? undefined : nextTab,
            thread: undefined,
            project: undefined,
          }),
          ...(mobile ? { replace: true } : {}),
        });
      }}
      threadRootId={search.thread ?? null}
      onOpenThread={(rootId) => {
        const mobile = isMobileViewport();
        void navigate({
          to: '/chat/$conversationId',
          params: { conversationId: conversationId ?? '' },
          // Функциональная форма: посторонние search-параметры
          // (стек карточек ?cards=) СОХРАНЯЮТСЯ — закрытие треда
          // не размонтирует карточку поверх (вердикт валидатора
          // #42: navigate c объектом затирает search целиком).
          search: (prev) => ({ ...prev, thread: rootId }),
          ...(mobile
            ? {
                state: (prev) => ({
                  ...stripExitGuardFlags(prev),
                  nodusMobileThread: true,
                }),
              }
            : {}),
        });
      }}
      onCloseThread={() => {
        if (isMobileViewport()) {
          const state = currentChatHistoryState();
          if (state?.nodusMobileThread && !state.nodusOverlay) {
            window.history.back();
            return;
          }
          void navigate({
            to: '/chat/$conversationId',
            params: { conversationId: conversationId ?? '' },
            search: (prev) => ({ ...prev, thread: undefined }),
            state: (prev) => prev,
            replace: true,
          });
          return;
        }
        void navigate({
          to: '/chat/$conversationId',
          params: { conversationId: conversationId ?? '' },
          search: (prev) => ({ ...prev, thread: undefined }),
        });
      }}
    />
  );
}
