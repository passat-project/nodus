import { memo, useEffect, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ui } from '@nodus/contracts';
import { MessageGroup } from '@nodus/ui/components/message';
import { cn } from '@nodus/ui/lib/utils';
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@nodus/ui/components/message-scroller';

import { useAuthStore } from '../auth-store.js';
import {
  cachedConversation,
  useConversationById,
  useThreadMessages,
  useThreadStates,
} from './chat-queries.js';
import { canPostFeed, isDeactivatedDirect } from './conversations.js';
import { focusComposerWhenFree } from './composer-focus.js';
import { useThreadTyping } from './use-thread-typing.js';
import { useWatchThread } from './conversation-actions.js';
import { ChatComposer } from './chat-composer.js';
import { EmployeeCardNavProvider } from './employee-card-nav.js';
import { MentionTargetProvider } from './chat-message-author.js';
import { StickerSendContext } from './sticker-pack-window.js';
import { useChatAlignment } from './chat-layout.js';
import { addFiles } from './composer-files.js';
import { DayBubble } from './day-bubble.js';
import { FeedDropzone } from './feed-dropzone.js';
import { FeedScrollerButton } from './feed-scroller-button.js';
import { ThreadHeader } from './thread-header.js';
import { buildMessageRuns } from './message-groups.js';
import { selectionComposerProps, useFeedSelection } from './use-feed-selection.js';
import { useFeedViewportRead } from './use-viewport-read.js';
import { useIncomingFollow } from './use-incoming-follow.js';
import { useBoxSelection } from './use-box-selection.js';
import { ConversationViewsLine } from './views-line.js';
import { ScrollEndResponder } from './scroll-end-responder.js';
import { useHistoryLoader } from './use-history-loader.js';
import { JumpResponder } from './use-jump-responder.js';
import { ChatGalleryScopeContext, type ChatGalleryScopeConfig } from './media-lightbox-store.js';
import { useFeedSubmit } from './use-feed-submit.js';
import { useConversationHost } from './use-conversation-host.js';
import { useThreadHost } from './use-thread-host.js';
import { FeedLoadingPlaceholder, FeedWindowBlocks } from './feed-window-blocks.js';
import { buildThreadBlocks } from './thread-blocks.js';
import { useFeedEnterMotion } from './use-feed-enter-motion.js';
import { useFeedWindow, type FeedWindowApi } from './use-feed-window.js';
/**
 * Тред канала (вердикт владельца): «провалиться внутрь — обычный чат».
 * Шапка — моно-метка «Обсуждение»; корневой пост отделён штриховой линией и
 * живёт собственной серией из одного сообщения (имя/аватар/хвостик — полный
 * набор); ответы — разговорная лента с сериями одного автора (план
 * docs/mvp/archive/chat-messages-plan.md). Композер отправляет с threadRootId.
 * Обвязка линии A (#87): селект с полосой, drop-зона, jump-резидент окна
 * треда (цитаты/закрепы-ответы), черновики/вложения per scope. Пин-бара в
 * окне треда НЕТ (v1: закрепы живут у ленты; в Telegram пины топиков свои —
 * заложено моделью threadRootId в jump/pin-контрактах).
 *
 * Два варианта шапки (окно треда, #42): 'drill' — тред ЗАМЕНИЛ ленту (узкая
 * зона, карточки): кнопка «К ленте»; 'side' — тред ПОЛНОВЫСОТНЫМ окном РАДОМ
 * с лентой (Slack-паттерн, вердикт владельца 15.09.2026). У окна 'side' в
 * шапке справа — крестик «Закрыть» у края колонки (закон колонки, как у панели
 * «О чате»; вердикт 25.11.2026, #1061): выход виден, даже если полоса поста
 * ушла из вида. Полоса поста — честный тумблер («Обсудить →» / «Свернуть ←»),
 * Esc и повторный клик по полосе тоже закрывают. В 'drill' крестика нет —
 * только «К ленте» (решение 24.11.2026, #1021).
 */
export const ThreadPane = memo(function ThreadPane({
  conversationId,
  threadRootId,
  variant = 'drill',
  barClass = 'h-12',
  canPin,
  onClose,
}: {
  conversationId: string;
  threadRootId: string;
  variant?: 'drill' | 'side';
  /** Высота бара треда = высота бара хоста (линии border-b продолжаются
   *  друг в друга — канон панели беседы, `headerClass`). */
  barClass?: string;
  /** Явное право закреплять/откреплять (для проектного канала прокидывается `canPost`). */
  canPin?: boolean;
  onClose: () => void;
}) {
  const scope = `thread:${threadRootId}`;

  // Viewport окна треда — цель прыжка (scroll-jump, вердикт 25.09) и датчик
  // «у низа» для гейта уведомлений (#1460: при прокрутке треда вверх попапы приходят).
  const viewportRef = useRef<HTMLDivElement>(null);
  // Открытая беседа для гейта уведомлений (#124/#300): реестр хостов —
  // закрытие окна треда не гасит признак, пока жива лента беседы.
  useConversationHost(conversationId);
  // Открытое окно ИМЕННО этого треда (#1072/#1460): область тишины для ответов
  // в нём (только у самого низа) — при скрытой панели или прокрутке вверх уведомления приходят.
  useThreadHost(conversationId, threadRootId, viewportRef);
  // Курсор — в композере треда (#1072): маунт-фокус registerComposer мог
  // перетереться поздними фокусами смены беседы (пуш-открытие треда поверх
  // уже открытого канала оставлял каретку в ленте); возвращаем после
  // оседания монтажа — передача между композерами штатна (composer-focus).
  useEffect(() => {
    focusComposerWhenFree(`thread:${threadRootId}`);
  }, [threadRootId]);
  const { data, isLoading } = useThreadMessages(conversationId, threadRootId);
  // Guardrail молнии (#177): размер беседы треда = размеру беседы.
  const me = useAuthStore((s) => s.user);
  const align = useChatAlignment();
  // Наблюдение и точка «есть новые» (раунд 3): состояния трэдов текущего
  // пользователя — кнопка «Следить» и индикатор чужой печати в шапке окна.
  const { data: threadStates } = useThreadStates(conversationId);
  const watched = threadStates?.get(threadRootId)?.watched ?? false;
  const watch = useWatchThread(conversationId);
  const typingLabel = useThreadTyping(conversationId, threadRootId);

  const rawItems = data?.items;
  const items = useMemo(() => rawItems ?? [], [rawItems]);
  const root = items.find((m) => m.id === threadRootId);
  const replies = useMemo(() => items.filter((m) => m.id !== threadRootId), [items, threadRootId]);
  const runs = useMemo(() => buildMessageRuns(replies, me?.id), [replies, me?.id]);
  const rootMine = root ? root.author.id === me?.id : false;
  const selection = useFeedSelection(scope, items, me?.id);
  // Рамочное выделение (#132 р.6, модель Telegram webk — правило одного
  // прохода: окно треда — тот же хост ленты, что беседа и посты канала).
  const box = useBoxSelection({
    scope,
    viewportRef,
    selectableIds: selection.orderedIds,
    selectionActive: selection.selectionActive,
  });
  const hasMore = (data?.nextCursor ?? null) !== null;
  // Догрузка истории ответов при прокрутке вверх (#307): невидимый sentinel,
  // кэш треда — тот же плоский (chatKeys.thread); место читателя при
  // преппенде держит окно ленты (#1133).
  const { topSentinel, loadingOlder } = useHistoryLoader({
    conversationId,
    threadRootId,
    viewportRef,
    hasMore,
    items,
    enabled: !isLoading && items.length > 0,
  });
  // Протокол хоста ленты (ответы — в тред threadRootId): отправка/правка,
  // submit окна вложений, ↑-правка последнего своего — use-feed-submit.ts.
  const { handleSubmit, handleEditLast } = useFeedSubmit({
    conversationId,
    scope,
    threadRootId,
    items,
    meId: me?.id,
  });

  // Окно ленты (#1134): корень треда — первый блок, ответы — сериями,
  // длинная серия одного автора — частями (message-run-parts.ts). Блоки
  // стабильны между рендерами (строки не перемонтируются): колбэки селекта
  // читаются из рефа на момент вызова, в зависимостях — только данные.
  const live = useRef(selection);
  live.current = selection;
  const selectionActive = selection.selectionActive;
  const selectedSet = selection.selectedSet;

  const queryClient = useQueryClient();
  // Реактивная подписка на беседу (в т.ч. вне первой страницы списка) — чтобы
  // счётчики реакций/упоминаний и права треда обновлялись без F5 (#1845).
  const conversation =
    useConversationById(conversationId) ?? cachedConversation(queryClient, conversationId) ?? null;
  const deactivatedDirect = conversation ? isDeactivatedDirect(conversation, me?.id) : false;
  const effectiveCanPin = canPin ?? (conversation ? canPostFeed(conversation, me?.id) : true);

  const blocks = useMemo(
    () =>
      buildThreadBlocks({
        root,
        rootMine,
        runs,
        align,
        conversationId,
        scope,
        selectionActive,
        selectedSet,
        live,
        hasMore,
        canPin: effectiveCanPin,
      }),
    [
      align,
      conversationId,
      effectiveCanPin,
      hasMore,
      root,
      rootMine,
      runs,
      scope,
      selectedSet,
      selectionActive,
    ],
  );
  // Плавный подъём ленты треда при добавлении нового ответа у низа (#1525) — ДО `useFeedWindow`.
  const windowApiRef = useRef<FeedWindowApi | null>(null);
  useFeedEnterMotion({
    items,
    meId: me?.id,
    viewportRef,
    enabled: !isLoading,
    onAfterAppend: () => windowApiRef.current?.afterScroll(),
  });
  const feedWindow = useFeedWindow({ scope, blocks, viewportRef, pinBottom: true });
  const windowApi = feedWindow.api;
  windowApiRef.current = windowApi;
  // Догон чужих ответов (#303): после `useFeedWindow`, без фонового автодогона
  // (`backgroundFollow: false`), чтобы в свёрнутом окне тред не проваливался в низ (#1569).
  useIncomingFollow({
    scope,
    items,
    meId: me?.id,
    viewportRef,
    enabled: true,
    compensateGrowth: false,
  });
  // Квитанции просмотров (#102 р.2, #1516): наблюдаем ТОЛЬКО ответы треда
  // (`replies`), а не корневой пост — иначе просмотр корня в пустом треде
  // слал бы квитанцию треда с seq ленты; в readOnly квитанции отключены.
  useFeedViewportRead(conversationId, viewportRef, replies, {
    threadRootId,
    observeKey: `${feedWindow.range.start}:${feedWindow.range.end}`,
    enabled: !conversation?.readOnly,
  });

  const galleryScope = useMemo<ChatGalleryScopeConfig>(
    () => ({
      mode: 'conversation',
      conversationId,
      kind: 'media',
      scope: 'thread',
      threadRootId,
    }),
    [conversationId, threadRootId],
  );

  // Обои чата — ТОЛЬКО НИЖЕ бара (канон «зона чата темнее только НИЖЕ бара»,
  // репорт владельца 24.11.2026 #1021): корень — тон рамы, как у колонки
  // ленты (ConversationBar вне ThreadFeed), обои накрывают ленту + композер.
  const canSendStickerInThread = !deactivatedDirect && !conversation?.readOnly;
  const stickerSendContext = useMemo(
    () => ({ conversationId, threadRootId, canSend: canSendStickerInThread }),
    [canSendStickerInThread, conversationId, threadRootId],
  );
  return (
    <EmployeeCardNavProvider conversationType={conversation?.type ?? 'project_channel'}>
      <StickerSendContext.Provider value={stickerSendContext}>
        <MentionTargetProvider focusId={deactivatedDirect ? null : scope}>
          <div className="flex h-full min-w-0 flex-1 flex-col">
            <ThreadHeader
              variant={variant}
              barClass={barClass}
              replyCount={replies.length}
              typingLabel={typingLabel}
              watched={watched}
              watchPending={watch.isPending}
              onToggleWatch={() => watch.mutate(threadRootId)}
              onClose={onClose}
            />
            <div className="flex min-h-0 flex-1 flex-col chat-wallpaper bg-chat-zone">
              <FeedDropzone
                className="relative flex min-h-0 flex-1 flex-col"
                disabled={deactivatedDirect}
                onFiles={(files) => addFiles(scope, files)}
              >
                {/* `autoScroll={false}` (#1516): автодогон ведут `useIncomingFollow`,
                `useFeedWindow({ pinBottom })` и `ScrollEndResponder` с учётом внимания. */}
                <MessageScrollerProvider autoScroll={false}>
                  <ScrollEndResponder
                    scope={scope}
                    viewportRef={viewportRef}
                    feedWindow={windowApi}
                  />
                  <JumpResponder
                    conversationId={conversationId}
                    threadRootId={threadRootId}
                    itemCount={items.length}
                    containerRef={viewportRef}
                    feedWindow={windowApi}
                  />
                  <MessageScroller className="min-h-0 flex-1">
                    <MessageScrollerViewport ref={viewportRef} className="[overflow-anchor:none]">
                      <MessageScrollerContent
                        className={cn(
                          'feed-reveal px-4 pt-4 pb-0',
                          (selection.selectionActive || box.active) && 'select-none',
                        )}
                      >
                        {/* Р.12: визуально пусто до feed-reveal; FeedLoadingPlaceholder
                        гасит отложенный MutationObserver-прыжок примитива (#1868). */}
                        {isLoading ? (
                          <FeedLoadingPlaceholder />
                        ) : (
                          <MessageGroup className="gap-0">
                            {/* Sentinel истории — первый элемент окна трэда (#307). */}
                            {topSentinel}
                            {/* Окно ленты (#1134): корень и серии ответов у экрана;
                            геометрию держит одна компенсация (#1133). */}
                            <ChatGalleryScopeContext.Provider value={galleryScope}>
                              <FeedWindowBlocks window={feedWindow} blocks={blocks} />
                            </ChatGalleryScopeContext.Provider>
                            {/* В тред передаём ТОЛЬКО `replies` (#1516): у корня `readBy`
                            относится к основной ленте канала и не должен утекать в тред. */}
                            <ConversationViewsLine
                              conversationId={conversationId}
                              conversation={conversation}
                              messages={replies}
                              className="mt-1"
                            />
                          </MessageGroup>
                        )}
                      </MessageScrollerContent>
                    </MessageScrollerViewport>
                    <DayBubble viewportRef={viewportRef} loading={loadingOlder} hasMore={hasMore} />
                    <FeedScrollerButton
                      conversationId={conversationId}
                      threadRootId={threadRootId}
                      unreadReactionsCount={conversation?.unreadReactionsCount ?? 0}
                      unreadMentionsCount={conversation?.unreadMentionsCount ?? 0}
                      readOnly={Boolean(conversation?.readOnly)}
                      viewportRef={viewportRef}
                      feedWindow={windowApi}
                    />
                  </MessageScroller>
                </MessageScrollerProvider>
              </FeedDropzone>
              <ChatComposer
                placeholder={ui.chat.replyPlaceholder}
                focusId={scope}
                conversationId={conversationId}
                typingThreadRootId={threadRootId}
                attachmentsEnabled
                onEditLast={handleEditLast}
                selection={selectionComposerProps(conversationId, selection)}
                disabledPlaceholder={deactivatedDirect ? ui.chat.directUnavailable : null}
                onSubmit={handleSubmit}
              />
            </div>
          </div>
        </MentionTargetProvider>
      </StickerSendContext.Provider>
    </EmployeeCardNavProvider>
  );
});
