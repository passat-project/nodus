import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { ui } from '@nodus/contracts';
import { MessageGroup } from '@nodus/ui/components/message';
import { cn } from '@nodus/ui/lib/utils';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@nodus/ui/components/message-scroller';

import { useAuthStore } from '../auth-store.js';
import { useThreadMessages, useThreadStates } from './chat-queries.js';
import { focusComposerWhenFree } from './composer-focus.js';
import { useThreadTyping } from './use-thread-typing.js';
import { useWatchThread } from './conversation-actions.js';
import { ChatComposer } from './chat-composer.js';
import { ChatMessageItem } from './chat-message.js';
import { addFiles } from './composer-files.js';
import { DayBubble } from './day-bubble.js';
import { DayChip } from './day-chip.js';
import { FeedDropzone } from './feed-dropzone.js';
import { MessageMenu } from './message-menu.js';
import { MessageRow } from './message-row.js';
import { ThreadHeader } from './thread-header.js';
import { buildMessageRuns, formatDayLabel, startsNewDay } from './message-groups.js';
import { splitRun } from './message-run-parts.js';
import { MessageRunView } from './message-run.js';
import { selectionComposerProps, useFeedSelection } from './use-feed-selection.js';
import { useFeedViewportRead } from './use-viewport-read.js';
import { useIncomingFollow } from './use-incoming-follow.js';
import { useBoxSelection } from './use-box-selection.js';
import { ConversationViewsLine } from './views-line.js';
import { ScrollEndResponder } from './scroll-end-responder.js';
import { useHistoryLoader } from './use-history-loader.js';
import { JumpResponder } from './use-jump-responder.js';
import { useFeedSubmit } from './use-feed-submit.js';
import { useConversationHost } from './use-conversation-host.js';
import { useThreadHost } from './use-thread-host.js';
import { FeedWindowBlocks } from './feed-window-blocks.js';
import { useFeedWindow } from './use-feed-window.js';
import type { FeedBlock } from './use-feed-window.js';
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
  onClose,
}: {
  conversationId: string;
  threadRootId: string;
  variant?: 'drill' | 'side';
  /** Высота бара треда = высота бара хоста (линии border-b продолжаются
   *  друг в друга — канон панели беседы, `headerClass`). */
  barClass?: string;
  onClose: () => void;
}) {
  const scope = `thread:${threadRootId}`;

  // Открытая беседа для гейта уведомлений (#124/#300): реестр хостов —
  // закрытие окна треда не гасит признак, пока жива лента беседы.
  useConversationHost(conversationId);
  // Открытое окно ИМЕННО этого треда (#1072): область тишины для ответов
  // в нём — при скрытой панели уведомления приходят (в ленте их не видно).
  useThreadHost(conversationId, threadRootId);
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
  // Viewport окна треда — цель прыжка (scroll-jump, вердикт 25.09).
  const viewportRef = useRef<HTMLDivElement>(null);
  // Рамочное выделение (#132 р.6, модель Telegram webk — правило одного
  // прохода: окно треда — тот же хост ленты, что беседа и посты канала).
  const box = useBoxSelection({
    scope,
    viewportRef,
    selectableIds: selection.orderedIds,
    selectionActive: selection.selectionActive,
  });
  // Догон чужих ответов (#303): во всех лентах (беседа/канал/заметки) входящее
  // чужое сообщение дёргает scroll-end тем же каналом, что и своя отправка, —
  // окно трэда было единственным хостом без догона: ответ рендерился «под
  // срезом» вьюпорта и читался как «новых сообщений нет». Свои ответы догон
  // не трогает (meId) — их просит композер.
  useIncomingFollow({
    scope,
    items,
    meId: me?.id,
    viewportRef,
    enabled: true,
  });
  // Догрузка истории ответов при прокрутке вверх (#307): тот же sentinel,
  // кэш треда — тот же плоский (chatKeys.thread); место читателя при
  // преппенде держит окно ленты (#1133).
  const { topSentinel } = useHistoryLoader({
    conversationId,
    threadRootId,
    viewportRef,
    hasMore: (data?.nextCursor ?? null) !== null,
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

  /** Корень треда — ВНЕ серий: полный набор (имя чужое, аватар и хвостик —
   *  свой слот, avatarSlot="avatar"); серия канона здесь не работает. */
  const renderRoot = useCallback(
    (message: (typeof items)[number]) => (
      <MessageRow
        messageId={message.id}
        selectionKey={message.clientMessageId}
        selectable={selectionActive && !message.deletedAt}
        selected={selectedSet.has(message.clientMessageId)}
        onToggle={(shift) => live.current.toggle(message.clientMessageId, shift)}
      >
        {message.deletedAt ? (
          <ChatMessageItem message={message} mine={rootMine} showName={!rootMine} />
        ) : (
          <MessageMenu
            message={message}
            mine={rootMine}
            conversationId={conversationId}
            scope={scope}
            messagesOfSelection={() => live.current.getSelectedMessages()}
            /* #968: окно обсуждения — язычок «Ответить» нужен и у корня
               треда: цитата поста в ответе — ответ конкретному человеку,
               а не второй вход в обсуждение (тот — в ленте канала). */
            inThread
          >
            <ChatMessageItem
              message={message}
              mine={rootMine}
              showName={!rootMine}
              reactionsHidden={selectionActive}
            />
          </MessageMenu>
        )}
      </MessageRow>
    ),
    [conversationId, rootMine, scope, selectedSet, selectionActive],
  );

  const blocks = useMemo<FeedBlock[]>(() => {
    const list: FeedBlock[] = [];
    if (root) {
      list.push({
        key: `root:${root.id}`,
        day: formatDayLabel(root.createdAt),
        messageIds: [root.id],
        node: (
          <MessageScrollerItem messageId={root.id}>
            {renderRoot(root)}
            <span aria-hidden className="mt-3 block border-b border-dashed border-border" />
          </MessageScrollerItem>
        ),
      });
    }
    runs.forEach((run, runIndex) => {
      const prevLast = runIndex === 0 ? root : runs[runIndex - 1]?.last;
      const { first } = run;
      const newDay = startsNewDay(prevLast, first);
      splitRun(run).forEach((part, partIndex) =>
        list.push({
          key: part.first.id,
          day: formatDayLabel(first.createdAt),
          messageIds: part.items.map((message) => message.id),
          seriesKey: run.first.id,
          seriesPart: partIndex,
          spacingBefore: partIndex === 0 ? 'series' : 'chat-run',
          node: (
            <>
              {partIndex === 0 && newDay ? (
                <MessageScrollerItem>
                  <DayChip label={formatDayLabel(first.createdAt)} />
                </MessageScrollerItem>
              ) : null}
              <MessageRunView
                run={part}
                part={part}
                showName={!run.mine}
                renderItem={(message, attrs) => (
                  <MessageScrollerItem messageId={message.id} style={attrs.style}>
                    <MessageRow
                      messageId={message.id}
                      selectionKey={message.clientMessageId}
                      selectable={selectionActive && !message.deletedAt}
                      selected={selectedSet.has(message.clientMessageId)}
                      onToggle={(shift) => live.current.toggle(message.clientMessageId, shift)}
                    >
                      {message.deletedAt ? (
                        <ChatMessageItem
                          message={message}
                          mine={run.mine}
                          showName={attrs.showName}
                          avatarSlot="none"
                          tail={attrs.tail}
                        />
                      ) : (
                        <MessageMenu
                          message={message}
                          mine={run.mine}
                          conversationId={conversationId}
                          scope={scope}
                          messagesOfSelection={live.current.getSelectedMessages}
                          /* #968: ответы треда — цитата соседнего
                             сообщения тем же композером треда. */
                          inThread
                        >
                          <ChatMessageItem
                            message={message}
                            mine={run.mine}
                            showName={attrs.showName}
                            avatarSlot="none"
                            tail={attrs.tail}
                            reactionsHidden={selectionActive}
                          />
                        </MessageMenu>
                      )}
                    </MessageRow>
                  </MessageScrollerItem>
                )}
              />
            </>
          ),
        }),
      );
    });
    return list;
  }, [conversationId, renderRoot, root, runs, scope, selectedSet, selectionActive]);
  const feedWindow = useFeedWindow({ scope, blocks, viewportRef });
  const windowApi = feedWindow.api;
  // Квитанции просмотров (#102 р.2): watermark беседы («увидел где угодно»)
  // И трэда (threadRootId — гасит точку «есть новые», раунд 3); окно
  // переставилось — строки новые, наблюдение начинается заново.
  useFeedViewportRead(conversationId, viewportRef, items, {
    threadRootId,
    observeKey: `${feedWindow.range.start}:${feedWindow.range.end}`,
  });

  // Обои чата — ТОЛЬКО НИЖЕ бара (канон «зона чата темнее только НИЖЕ бара»,
  // репорт владельца 24.11.2026 #1021): корень — тон рамы, как у колонки
  // ленты (ConversationBar вне ThreadFeed), обои накрывают ленту + композер.
  return (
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
          onFiles={(files) => addFiles(scope, files)}
        >
          <MessageScrollerProvider autoScroll>
            <ScrollEndResponder scope={scope} />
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
                  {/* Р.12: скелетоны-полоски убраны (артефакт первого
                      открытия, см. conversation-pane); пусто → feed-reveal. */}
                  {isLoading ? null : (
                    <MessageGroup className="gap-3">
                      {/* Sentinel истории — первый элемент окна трэда (#307). */}
                      {topSentinel}
                      {/* Окно ленты (#1134): корень и серии ответов у экрана;
                          геометрию держит одна компенсация (#1133). */}
                      <FeedWindowBlocks window={feedWindow} blocks={blocks} />
                      <ConversationViewsLine
                        conversationId={conversationId}
                        messages={items}
                        className="-mt-[3px]"
                      />
                    </MessageGroup>
                  )}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <DayBubble viewportRef={viewportRef} />
              <MessageScrollerButton />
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
          onSubmit={handleSubmit}
        />
      </div>
    </div>
  );
});
