import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ui } from '@nodus/contracts';
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@nodus/ui/components/message-scroller';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { MessageGroup } from '@nodus/ui/components/message';
import { cn } from '@nodus/ui/lib/utils';
import type { ChatMessage } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { useChannelBlocks } from './channel-blocks.js';
import { ChatComposer } from './chat-composer.js';
import { useChatAlignment } from './chat-layout.js';
import { ConversationViewsLine } from './views-line.js';
import { addFiles } from './composer-files.js';
import { FeedDropzone } from './feed-dropzone.js';
import { FeedScrollerButton } from './feed-scroller-button.js';
import { buildMessageRuns } from './message-groups.js';
import { DayBubble } from './day-bubble.js';
import { PinBar } from './pin-bar.js';
import { ScrollEndResponder } from './scroll-end-responder.js';
import { useHistoryLoader } from './use-history-loader.js';
import { FeedWindowBlocks } from './feed-window-blocks.js';
import { useFeedEnterMotion } from './use-feed-enter-motion.js';
import { useFeedWindow, type FeedWindowApi } from './use-feed-window.js';
import { FeedPositionAnchor, useFeedPositionMemory } from './feed-position.js';
import type { FeedPosition } from './feed-position-store.js';
import { useIncomingFollow } from './use-incoming-follow.js';
import { useJumpResponder } from './use-jump-responder.js';
import { ChatGalleryScopeContext, type ChatGalleryScopeConfig } from './media-lightbox-store.js';
import { useFeedViewportRead } from './use-viewport-read.js';
import { selectionComposerProps, useFeedSelection } from './use-feed-selection.js';
import { useBoxSelection } from './use-box-selection.js';
import {
  cachedConversation,
  useConversations,
  useConversationMessages,
  useThreadStates,
} from './chat-queries.js';
import { canPostFeed } from './conversations.js';
import { useFeedSubmit } from './use-feed-submit.js';
import { useConversationHost } from './use-conversation-host.js';
import { useChannelUnreadThreadNav } from './unread-thread-nav.js';

/** Строка ленты канала — корневой пост (ответы треда в ленте не рисуются). */
export const isFeedRoot = (message: ChatMessage): boolean =>
  message.threadRootId === null && message.replyToId === null;

/** Предел якорной фазы (страховка зависшего восстановления места): как у беседы. */
const ANCHOR_TIMEOUT_MS = 1500;

/**
 * Тело ленты канала (вердикт владельца 2026-09-10): каждое сообщение канала —
 * новость-тред. Корневые сообщения — плоские карточки-посты (не пузыри)
 * ОГРАНИЧЕННОЙ ширины (max-w-2xl, референс — каналы Битрикс24). Грамматика
 * поста (рефы владельца 14.09.2026): автор сверху; вложения ВЫШЕ текста;
 * реакции + мета (пин/«изменено»/время — ОБЩИЙ компонент с пузырём чата,
 * `message-meta.tsx`, #96) одной строкой внизу; ответы — отдельной тонированной
 * полосой с аватарами участников и счётчиком и входом «Обсудить».
 * Обвязка линии A (#87): пин-бар ленты (клик по закрепленному ответу треда
 * открывает окно), режим селекта постов, drop-зона файлов, DOM-jump к посту.
 * «Ответить» в меню поста = открыть тред (канон: ответы канала — треды).
 *
 * #175: скролл-стек — ОБЩИЙ с лентой беседы (MessageScroller-примитив +
 * ScrollEndResponder + useIncomingFollow + FeedScrollerButton): стрелка
 * «вниз» с чипом непрочитанных, автодогон чужих постов «у низа», pre-paint
 * компенсация роста (чип реакции не двигает ленту) — единая логика чатов и
 * каналов. Канал открывается ВНИЗ (вердикт раунда 4) — авто-режим примитива
 * включён с маунта, композер догоняет свои посты тем же scroll-end-store.
 * Исключение — запомненное место чтения (#1135, как в Telegram): канал
 * открывается на нём, до низа — стрелкой.
 *
 * Лента — окно (#1134, use-feed-window): в DOM только серии у экрана,
 * геометрию держит одна компенсация (браузерное якорение выключено, #1133).
 * Блоки постов строит `channel-blocks.tsx`; гейт места после перезапуска —
 * `ThreadFeed` (thread-feed.tsx).
 */

/** Scope ленты канала (выделение, черновик, память высот и места чтения).
 *  Одним значением читает гейт места (`thread-feed.tsx`) и пишет лента:
 *  разъедутся ключи — канал перестанет открываться на запомненном месте. */
export const channelFeedScope = (conversationId: string): string => `feed:${conversationId}`;

export function ChannelFeed({
  conversationId,
  position,
  onOpenThread,
  onCloseThread,
  openThreadId,
  canPost,
  showWallpaper = true,
}: {
  conversationId: string;
  /** Запомненное место чтения; null — открыть вниз. */
  position: FeedPosition | null;
  onOpenThread: (rootId: string) => void;
  onCloseThread: () => void;
  openThreadId: string | null;
  canPost?: boolean;
  /** Отключается, когда общий фон уже лежит под шапкой в родительском мессенджере. */
  showWallpaper?: boolean;
}) {
  const scope = channelFeedScope(conversationId);

  const viewportRef = useRef<HTMLDivElement>(null);
  // Открытая беседа для гейта уведомлений (#124/#300/#1460): реестр хостов —
  // анмаунт одного хоста не гасит признак, пока жив другой (лента+тред);
  // viewportRef даёт гейту «у низа» для показа попапов при прокрутке вверх.
  useConversationHost(conversationId, viewportRef);
  const { data, isLoading } = useConversationMessages(conversationId);
  // Право публикации в ленту (I8 на клиенте — только UX; сервер проверяет
  // матрицу сам): без post композер ленты гасится, обсуждение — в тредах.
  const queryClient = useQueryClient();
  const { data: conversationsData } = useConversations();
  const conversation =
    conversationsData?.items.find((c) => c.id === conversationId) ??
    cachedConversation(queryClient, conversationId) ??
    null;
  // Доменный гейт (канал проекта) действует сразу, не дожидаясь списка
  // бесед: иначе композер «объявления» на миг доступен наблюдателю.
  const canPostNow = canPost ?? (conversation !== null ? canPostFeed(conversation) : true);
  // Состояния трэдов текущего пользователя (раунд 3): точка «есть новые» на
  // счётчике ответов поста — только наблюдателям трэда.
  const { data: threadStates } = useThreadStates(conversationId);
  const me = useAuthStore((s) => s.user);
  // «По обе стороны» (#151): свои посты каналов прижимаются вправо, как
  // пузыри чата; посты-карточки уважают ту же настройку, что и сообщения.
  const align = useChatAlignment();

  const rawItems = data?.items;
  const items = useMemo(() => rawItems ?? [], [rawItems]);
  const roots = useMemo(() => items.filter(isFeedRoot), [items]);
  // Якорная фаза — только у запомненного места: пока оно не встало,
  // авто-догон и примитив молчат (иначе ленту утащит в конец).
  const [anchoring, setAnchoring] = useState(position !== null);
  const releaseAnchor = useCallback(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => setAnchoring(false)));
  }, []);
  useEffect(() => {
    if (!anchoring) return;
    const t = window.setTimeout(() => setAnchoring(false), ANCHOR_TIMEOUT_MS);
    return () => window.clearTimeout(t);
  }, [anchoring]);
  const repliesByRoot = useMemo(() => {
    const map = new Map<string, typeof items>();
    for (const message of items) {
      if (!message.threadRootId) continue;
      const list = map.get(message.threadRootId) ?? [];
      list.push(message);
      map.set(message.threadRootId, list);
    }
    return map;
  }, [items]);

  const selection = useFeedSelection(scope, roots, me?.id);
  // Рамочное выделение (#132 р.6 — модель Telegram webk, та же логика,
  // что сообщения чатов, вердикт «не разделять»); якорь — скролл-контейнер
  // постов.
  const box = useBoxSelection({
    scope,
    viewportRef,
    selectableIds: selection.orderedIds,
    selectionActive: selection.selectionActive,
  });
  const hasMore = (data?.nextCursor ?? null) !== null;
  // Догрузка истории постов при прокрутке вверх (#307): невидимый sentinel
  // у верха; место читателя при преппенде держит окно ленты (#1133).
  const { topSentinel, loadingOlder } = useHistoryLoader({
    conversationId,
    viewportRef,
    hasMore,
    items,
    enabled: !isLoading && roots.length > 0,
  });

  // Окно ленты (#1134): серия постов с её дата-чипом — блок.
  const runs = useMemo(() => buildMessageRuns(roots, me?.id), [roots, me?.id]);
  const blocks = useChannelBlocks({
    runs,
    align,
    repliesByRoot,
    threadStates,
    selection,
    conversationId,
    scope,
    openThreadId,
    onOpenThread,
    onCloseThread,
    hasMore,
  });
  // Плавный подъём ленты канала при публикации нового поста у низа (#1525) — ДО `useFeedWindow`.
  const windowApiRef = useRef<FeedWindowApi | null>(null);
  useFeedEnterMotion({
    items: roots,
    meId: me?.id,
    viewportRef,
    enabled: !anchoring,
    onAfterAppend: () => windowApiRef.current?.afterScroll(),
  });
  const feedWindow = useFeedWindow({ scope, blocks, viewportRef, pinBottom: !anchoring });
  const windowApi = feedWindow.api;
  windowApiRef.current = windowApi;
  useJumpResponder({
    conversationId,
    threadRootId: null,
    itemCount: roots.length,
    containerRef: viewportRef,
    feedWindow: windowApi,
  });
  // Квитанции просмотров (#102 р.2): IO по строкам постов, root=viewport
  // примитива (механика — use-viewport-read.ts); окно переставилось — строки
  // новые, наблюдение начинается заново. Выключается в readOnly и на якорении (#1516).
  useFeedViewportRead(conversationId, viewportRef, roots, {
    observeKey: `${feedWindow.range.start}:${feedWindow.range.end}`,
    enabled: !conversation?.readOnly && !anchoring,
  });
  // Место чтения (#1135): пишется, когда ленту не ведёт якорь открытия.
  useFeedPositionMemory({
    userId: me?.id,
    scope,
    viewportRef,
    items: roots,
    enabled: !anchoring,
  });
  // Первый непрочитанный пост — цель стрелки «вниз» и верхний зажим фоновой
  // подкрутки (#175, #1569): по живому watermark из списка бесед.
  const myLastReadSeq = conversation?.myLastReadSeq ?? null;
  const firstUnreadId = useMemo(() => {
    if (myLastReadSeq === null || (conversation?.unreadCount ?? 0) === 0) return null;
    return (
      roots.find((m) => m.seq > myLastReadSeq && !m.deletedAt && m.author.id !== me?.id)?.id ?? null
    );
  }, [roots, myLastReadSeq, conversation?.unreadCount, me?.id]);
  // Догон чужих постов (#175, #1569): ПОСЛЕ `useFeedWindow` и `firstUnreadId`,
  // чтобы фоновая подкрутка останавливалась на первом непрочитанном посте с
  // контекстом сверху и синхронизировала якорь окна.
  const handleAfterBgScroll = useCallback(() => windowApiRef.current?.afterScroll(), []);
  const handleRevealUnreadAnchor = useCallback(
    (id: string, onReady: (row: HTMLElement | null) => void) =>
      windowApiRef.current?.reveal(id, onReady),
    [],
  );
  useIncomingFollow({
    scope,
    items: roots,
    meId: me?.id,
    viewportRef,
    enabled: !anchoring,
    compensateGrowth: false,
    backgroundFollow: true,
    unreadAnchorId: firstUnreadId,
    onAfterBackgroundScroll: handleAfterBgScroll,
    onRevealUnreadAnchor: handleRevealUnreadAnchor,
  });
  // Навигация к непрочитанным обсуждениям канала (#1297): когда корневые посты
  // прочитаны, кнопка снизу показывает стрелку в сторону ближайшего треда со счётчиком.
  const unreadThreadNav = useChannelUnreadThreadNav({
    conversationId,
    roots,
    threadStates,
    openThreadId,
    viewportRef,
    feedWindow: windowApi,
    onOpenThread,
  });

  // Протокол хоста ленты: отправка/правка, submit окна вложений, ↑-правка
  // последнего своего поста — use-feed-submit.ts.
  const { handleSubmit, handleEditLast } = useFeedSubmit({
    conversationId,
    scope,
    items: roots,
    meId: me?.id,
  });

  const galleryScope = useMemo<ChatGalleryScopeConfig>(
    () => ({ mode: 'conversation', conversationId, kind: 'media', scope: 'root' }),
    [conversationId],
  );

  return (
    <div
      className={cn(
        'flex h-full min-w-0 flex-1 flex-col',
        showWallpaper && 'chat-wallpaper bg-chat-zone',
      )}
    >
      {/* Пин-бар НА МЕСТЕ и в селекте: батч-команды — узкий островок
          композера (вердикт 24.09 — верх ленты не двигается). */}
      <PinBar conversationId={conversationId} onOpenThread={onOpenThread} />
      <FeedDropzone
        className="relative flex min-h-0 flex-1 flex-col"
        onFiles={(files) => addFiles(scope, files)}
      >
        {/* Штатный прыжок примитива «в конец» при первых данных не выключается
            (у примитива нет «без дефолта»: undefined — это 'end'). С запомненным
            местом (#1135) его применяют эффекты самого примитива — после
            эффектов всех его детей; восстановление места исполняет проход
            геометрии хозяина окна (`FeedWindowApi.restore`) — ещё позже, тем же
            коммитом до отрисовки (как в conversation-pane). */}
        {/* `autoScroll={false}` (#1516): живой автодогон ведут `useIncomingFollow`,
            `useFeedWindow({ pinBottom })` и `ScrollEndResponder` с учётом внимания;
            встроенный `autoScroll` примитива телепортировал бы ленту вниз после простоя. */}
        <MessageScrollerProvider autoScroll={false}>
          {position ? (
            <FeedPositionAnchor
              position={position}
              items={roots}
              isLoading={isLoading}
              viewportRef={viewportRef}
              feedWindow={windowApi}
              onRestored={releaseAnchor}
            />
          ) : null}
          <ScrollEndResponder scope={scope} viewportRef={viewportRef} feedWindow={windowApi} />
          {/* Браузерное якорение выключено: геометрию держит окно ленты —
              ровно одна компенсация (#1133). */}
          <MessageScroller className="@container min-h-0 flex-1">
            <MessageScrollerViewport ref={viewportRef} className="[overflow-anchor:none]">
              {/* Р.12: скелетоны-полоски убраны (три широкие полосы на первое
                  открытие после перезагрузки читались артефактом); лента
                  загрузки — пустая, контент проявляется feed-reveal. */}
              <MessageScrollerContent
                className={cn(
                  'feed-reveal pt-2 pr-4 pb-0 pl-4 @[480px]:pr-16',
                  (selection.selectionActive || box.active) && 'select-none',
                )}
              >
                {isLoading ? null : roots.length === 0 ? (
                  <div className="flex h-full items-center justify-center">
                    <Empty>
                      <EmptyTitle>{ui.chat.feedEmpty}</EmptyTitle>
                    </Empty>
                  </div>
                ) : (
                  <MessageGroup className="gap-0">
                    {/* Sentinel истории — первый элемент ленты (#307). */}
                    {topSentinel}
                    {/* Р.7: лента ЯКОРИТСЯ НИЗОМ (модель Telegram: переписка
                        растёт снизу вверх — первый пост внизу, пустоты под
                        контентом не бывает): якорение низа — канон
                        MessageScrollerContent (h-max min-h-full justify-end),
                        pill «Просмотрено» всегда у нижней кромки статично. */}
                    <ChatGalleryScopeContext.Provider value={galleryScope}>
                      <FeedWindowBlocks window={feedWindow} blocks={blocks} />
                    </ChatGalleryScopeContext.Provider>
                    {/* Метка просмотров — ВСЕГДА последний элемент ленты постов
                        (модель Битрикс24); текст фильтруется от автора нижнего
                        поста (views-line); зазор сверху = 1.5× нижнего (#132 р.2). */}
                    {/* Пилюля просмотров — ВСЕГДА СЛЕВА (вердикт владельца 29.09:
                        не выравнивается по сторонам даже в «По обе стороны»). */}
                    <ConversationViewsLine
                      conversationId={conversationId}
                      conversation={conversation}
                      messages={roots}
                      className="mt-1"
                    />
                  </MessageGroup>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <DayBubble viewportRef={viewportRef} loading={loadingOlder} hasMore={hasMore} />
            {/* Стрелка «вниз» (#175): та же, что в чатах, — с непрочитанными
                плавный прыжок к первому непрочитанному посту, без — в конец;
                чип-счётчик непрочитанных живёт на кнопке. */}
            <FeedScrollerButton
              firstUnreadId={firstUnreadId}
              viewportRef={viewportRef}
              unreadCount={conversation?.unreadCount ?? 0}
              feedWindow={windowApi}
              threadUnread={unreadThreadNav}
            />
          </MessageScroller>
        </MessageScrollerProvider>
      </FeedDropzone>
      {/* Композер ленты ВСЕГДА смонтирован (р.8): с правами — полный ввод,
        без прав — строка-заглушка ВНУТРИ островка (disabledPlaceholder) —
        выход из мультиселекта морфится в заглушку той же анимацией, а не
        мгновенной подменой; в селекте — узкий батч-островок (р.6). Гейт
        «нет права post» — только UX (I8: сервер проверяет матрицу сам). */}
      <ChatComposer
        placeholder={ui.chat.newPostPlaceholder}
        focusId={scope}
        conversationId={conversationId}
        projectId={conversation?.project?.id}
        attachmentsEnabled
        onEditLast={handleEditLast}
        selection={selectionComposerProps(conversationId, selection)}
        disabledPlaceholder={!canPostNow ? ui.chat.composerNoPostRights : null}
        onSubmit={handleSubmit}
      />
    </div>
  );
}
