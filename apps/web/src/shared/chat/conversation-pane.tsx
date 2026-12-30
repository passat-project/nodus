/* eslint-disable nodus-internal/max-lines-warn -- единая панель чата (история, composer, read-only, WS-догон): правка #1961 добавила 2 строки пропса readOnlyTaskChat */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ui } from '@nodus/contracts';
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@nodus/ui/components/message-scroller';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { toast } from 'sonner';
import { MessageGroup } from '@nodus/ui/components/message';
import type { ConversationListItem } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { ApiError } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { useConversationMessages, useConversations } from './chat-queries.js';
import { canCreatePoll, canPostFeed, isDeactivatedDirect } from './conversations.js';
import { useConversationById, useJoinConversation } from './project-space-queries.js';
import { ChatComposer } from './chat-composer.js';
import { addFiles } from './composer-files.js';
import { ConversationOpen, FeedSkeleton, feedPositionScope } from './conversation-open.js';
import { EmployeeCardNavProvider } from './employee-card-nav.js';
import { MentionTargetProvider } from './chat-message-author.js';
import { StickerSendContext } from './sticker-pack-window.js';
import { useConversationBlocks } from './conversation-blocks.js';
import { DayBubble } from './day-bubble.js';
import { FeedDropzone } from './feed-dropzone.js';
import { FeedScrollerButton } from './feed-scroller-button.js';
import { FeedPositionAnchor, useFeedPositionMemory } from './feed-position.js';
import { useSystemLogCollapse } from './system-log-collapse.js';
import type { OpenAnchorDecision } from './open-anchor.js';
import { PinBar } from './pin-bar.js';
import { ScrollEndResponder } from './scroll-end-responder.js';
import { useHistoryLoader } from './use-history-loader.js';
import { FeedLoadingPlaceholder, FeedWindowBlocks } from './feed-window-blocks.js';
import { useFeedEnterMotion } from './use-feed-enter-motion.js';
import { useFeedWindow, type FeedWindowApi } from './use-feed-window.js';
import { useFeedViewportRead } from './use-viewport-read.js';
import { useIncomingFollow } from './use-incoming-follow.js';
import { useLocalReadSeq } from './use-local-read-seq.js';
import { effectiveReadSeq } from './unread-divider.js';
import { useUnreadDivider } from './use-unread-divider.js';
import { ConversationViewsLine } from './views-line.js';
import { UnreadAnchor } from './use-unread-anchor.js';
import { selectionComposerProps, useFeedSelection } from './use-feed-selection.js';
import { useBoxSelection } from './use-box-selection.js';
import { reconcileServerDraft } from './draft-sync.js';
import { JumpResponder } from './use-jump-responder.js';
import { ChatGalleryScopeContext, type ChatGalleryScopeConfig } from './media-lightbox-store.js';
import { useFeedSubmit } from './use-feed-submit.js';
import { useConversationHost } from './use-conversation-host.js';
// >300 строк — обоснование (I5): лента беседы — якорь открытия (раунд 4),
// селект/рамка/прочтения/jump-резиденты в одном потоке; серия вынесена
// в message-run.tsx, блоки окна — в conversation-blocks.tsx, само окно — в
// use-feed-window.tsx, решение об якоре и гейт места чтения — в
// conversation-open.tsx; оставшееся — хост-обвязка, деление размыло бы её.

/**
 * Обычная беседа (групповой/личный чат, чаты задачи и писем): лента на
 * MessageScroller + композер. Серии одного автора (message-groups), дата-чипы,
 * контекстное меню по правому клику (MessageMenu). Обвязка линии A (#87):
 * сверху — полоса селекта (активен) или лента закрепов (пин-бар); drop-зона
 * файлов на ленте; jump-резидент (цитаты/закрепы/«Переслано от»); черновики
 * и вложения композера — в drafts-сторе per scope.
 *
 * Раунд 3: тело КЕИТСЯ по conversationId (свежий MessageScroller на каждую
 * беседу — до этого переключение сохраняло позицию прокрутки прошлой) и
 * открывается НА ЯКОРЕ открытия (conversation-open.tsx: прыжок > запомненное
 * место чтения > первое непрочитанное, модель Telegram); авто-догон
 * включается только после якоря и только когда пользователь сам у низа
 * (модальный autoScroll примитива).
 *
 * Раунд 4: решение об якоре — АСИНХРОННО-НАДЁЖНОЕ. Раньше unreadCount читался
 * на маунте из списка бесед, а при холодном deep-link список ещё не загружен
 * (conversation=undefined → якоря нет) — лента открывалась в конец, и
 * авто-догон «прочитывал» весь хвост. Теперь тело ленты гейтится готовностью
 * списка (обычно мгновенно из кэша; холодный вход — первый запрос, максимум
 * 1.5 c таймаута), и решение принимает decideOpenAnchor уже по данным.
 *
 * Лента — окно (#1134): в DOM только серии у экрана с запасом, геометрию
 * держит use-feed-window (одна компенсация, браузерное якорение выключено,
 * #1133). Переключение бесед не зависит от того, сколько истории просмотрено.
 */
export function ConversationPane({
  conversationId,
  showAuthor = true,
  composerPlaceholder = ui.chat.newMessage,
  emptyLabel = ui.chat.directEmpty,
  conversation,
  composerClassName,
  showWallpaper = true,
}: {
  conversationId: string;
  showAuthor?: boolean;
  composerPlaceholder?: string;
  emptyLabel?: string;
  /** Геометрия композера хоста (карточка задачи: высота покоя = бар действий). */
  composerClassName?: string;
  /** Отключается, когда фон уже вынесен на внешний контейнер мессенджера. */
  showWallpaper?: boolean;
  /** Строка беседы от find-or-create хоста (чат задачи, личка): якорь
   *  непрочитанных и черновик, когда беседы нет в первой странице списка. */
  conversation?: ConversationListItem;
}) {
  const galleryScope = useMemo<ChatGalleryScopeConfig>(
    () => ({
      mode: 'conversation',
      conversationId,
      kind: 'media',
      scope: 'all',
      canForward: !conversation?.readOnly,
    }),
    [conversation?.readOnly, conversationId],
  );

  return (
    <div
      className={cn(
        'flex h-full min-w-0 flex-1 flex-col',
        showWallpaper && 'chat-wallpaper bg-chat-zone',
      )}
    >
      <ChatGalleryScopeContext.Provider value={galleryScope}>
        <ConversationBody
          key={conversationId}
          conversationId={conversationId}
          showAuthor={showAuthor}
          composerPlaceholder={composerPlaceholder}
          emptyLabel={emptyLabel}
          fallback={conversation}
          composerClassName={composerClassName}
        />
      </ChatGalleryScopeContext.Provider>
    </div>
  );
}

/** Предел ожидания списка бесед (страховка зависшего запроса): дольше —
 *  обычное открытие без якоря (деградация раунда 3), лента не висит. */
const LIST_GATE_TIMEOUT_MS = 1500;

/** Лента беседы: гейт готовности списка → якорь открытия (с гейтом места) → тело. */
function ConversationBody({
  conversationId,
  showAuthor,
  composerPlaceholder,
  emptyLabel,
  fallback,
  composerClassName,
}: {
  conversationId: string;
  showAuthor: boolean;
  composerPlaceholder: string;
  emptyLabel: string;
  fallback?: ConversationListItem;
  composerClassName?: string;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const listQuery = useConversations();
  const fromList = listQuery.data?.items.find((c) => c.id === conversationId) ?? null;
  const needsById = !fallback && !fromList;
  const byIdQuery = useConversationById(conversationId, needsById);
  const conversation = fromList ?? fallback ?? byIdQuery.data ?? null;

  // Гейт открытия (раунд 4, #1460): решение об якоре и стартовой плашке требует
  // myLastReadSeq и unreadCount — ждём и список бесед, и догрузку отдельной
  // беседы (`byIdQuery`), если она не попала на первую страницу списка.
  // Строка от хоста (fallback) уже несёт myLastReadSeq — гейт не нужен.
  const [gateTimedOut, setGateTimedOut] = useState(false);
  const listPending = listQuery.data === undefined && !listQuery.isError;
  const byIdPending = needsById && byIdQuery.data === undefined && !byIdQuery.isError;
  const gatePending = !fallback && (listPending || byIdPending) && !gateTimedOut;
  useEffect(() => {
    if (!gatePending) return;
    const t = window.setTimeout(() => setGateTimedOut(true), LIST_GATE_TIMEOUT_MS);
    return () => window.clearTimeout(t);
  }, [gatePending]);

  const canCompose = !(
    (conversation?.readOnly && !conversation.canJoin) ||
    (conversation && isDeactivatedDirect(conversation, meId))
  );
  // Прямая отправка стикера из окна пака недоступна в read-only беседах,
  // у деактивированных собеседников и в чатах без права `post` (#1916).
  const canSendSticker =
    canCompose &&
    !conversation?.readOnly &&
    (conversation ? canPostFeed(conversation, meId) : true);
  const stickerSendContext = useMemo(
    () => ({ conversationId, threadRootId: null as string | null, canSend: canSendSticker }),
    [canSendSticker, conversationId],
  );

  return (
    <>
      {/* Пин-бар остаётся НА МЕСТЕ и в селекте: батч-команды живёт в узком
          островке композера (вердикт 24.09 — верх ленты не двигается), и
          реактивно получает `canUnpin` из загруженной беседы (#1711). */}
      <PinBar
        conversationId={conversationId}
        canUnpin={conversation ? canPostFeed(conversation, meId) : false}
      />
      {gatePending ? (
        <FeedSkeleton />
      ) : (
        <EmployeeCardNavProvider conversationType={conversation?.type}>
          <StickerSendContext.Provider value={stickerSendContext}>
            {/* Таргет имени = живой композер: readOnly с auto-join даёт полноценный
              композер — таргет жив; readOnly без canJoin или личка с уволенным —
              заглушка, реестр не регистрируется → span (#1560). */}
            <MentionTargetProvider focusId={canCompose ? `conversation:${conversationId}` : null}>
              <ConversationOpen
                conversationId={conversationId}
                conversation={conversation}
                feed={(open) => (
                  <ConversationFeed
                    open={open}
                    conversationId={conversationId}
                    conversation={conversation}
                    showAuthor={showAuthor}
                    composerPlaceholder={composerPlaceholder}
                    emptyLabel={emptyLabel}
                    composerClassName={composerClassName}
                  />
                )}
              />
            </MentionTargetProvider>
          </StickerSendContext.Provider>
        </EmployeeCardNavProvider>
      )}
    </>
  );
}

/** Тело ленты: монтируется ТОЛЬКО по готовому списку бесед с решённым якорем. */
function ConversationFeed({
  open,
  conversationId,
  conversation,
  showAuthor,
  composerPlaceholder,
  emptyLabel,
  composerClassName,
}: {
  /** Решение об якоре открытия — один раз на маунте (conversation-open.tsx). */
  open: OpenAnchorDecision;
  conversationId: string;
  conversation: ConversationListItem | null;
  showAuthor: boolean;
  composerPlaceholder: string;
  emptyLabel: string;
  composerClassName?: string;
}) {
  const scope = `conversation:${conversationId}`;

  // Реконсилейшн серверного черновика (#132, «залипший Огонёк»): в
  // инициализаторе состояния — синхронно ДО рендера композера, поле получает
  // текст сразу; локальный слой первичен (логика — draft-sync.ts).
  useState(() => {
    reconcileServerDraft(scope, conversation);
    return true;
  });

  // Viewport ленты — цель прыжка (scroll-jump) и датчик «у низа» для
  // гейта уведомлений (#1460: при прокрутке вверх попапы приходят).
  const viewportRef = useRef<HTMLDivElement>(null);
  // Открытая беседа для гейта уведомлений (#124/#300/#1460): реестр хостов —
  // анмаунт одного хоста не гасит признак, пока жив другой (лента+тред).
  useConversationHost(conversationId, viewportRef);
  const { data, isLoading, isFetching, error } = useConversationMessages(conversationId);
  const me = useAuthStore((s) => s.user);

  // Поиск беседы — правая панель (лупа в шапке, модель Битрикс24): лента
  // не фильтруется, выдача и прыжки — в панели (#171 ревизия 04.10, раунд 3).
  const rawItems = data?.items;
  const items = useMemo(() => rawItems ?? [], [rawItems]);
  const selection = useFeedSelection(scope, items, me?.id);
  // Замораживаем решение об якоре на маунте (#1611, #1868): при недостижимом
  // `position` в `ConversationOpen` проп `open` пересчитывается на каждом рендере
  // и переход `unreadCount: 0 → 1` на живой ленте не должен монтировать свежий
  // `UnreadAnchor` или сбрасывать `userScrolledAwayRef` в `useFeedPositionMemory`.
  const [mountOpen] = useState(() => open);
  // Якорь открытия: пока не встал — авто-догон выключен (иначе примитив
  // дёрнул бы ленту в конец на первых данных). Снимается двойным rAF после
  // якоря; дальше модальный autoScroll: догон включается только фактом «пользователь у низа».
  const [anchoring, setAnchoring] = useState(mountOpen.anchoring);
  const [ignoreInitialOffset] = useState(
    () => mountOpen.anchoring && !mountOpen.position && !mountOpen.jump,
  );
  const releaseAnchor = useCallback(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => setAnchoring(false)));
  }, []);
  // Страховка (#880): якорь ждёт ГОТОВЫЕ данные (isFetching), но зависший
  // рефеч не должен навсегда блокировать autoScroll — предельный срок (как у
  // гейта списка) снимает блокировку; якорь доскроллит к непрочитанному, когда
  // данные всё же придут (UnreadAnchor остаётся взведённым до готовых данных).
  useEffect(() => {
    if (!anchoring) return;
    const t = window.setTimeout(() => setAnchoring(false), LIST_GATE_TIMEOUT_MS);
    return () => window.clearTimeout(t);
  }, [anchoring]);
  // Локальный знак прочтения ленты (#845): видимое/добавленное у низа лента
  // прочла, не дожидаясь троттла квитанций и медленного рефеча списка.
  const { localReadSeq, markSeen } = useLocalReadSeq({
    items,
    viewportRef,
    enabled: !anchoring,
  });

  // Плашка непрочитанных (#845, #1569, #1611): пока чат открыт, уже стоящая
  // плашка всегда статична (не пропадает при потере фокуса/простое); если плашки
  // не было и в неактивном окне пришли новые — ставится над первым новым;
  // переставляется только при переоткрытии чата или по клику на стрелку «вниз».
  const {
    dividerId: firstUnreadId,
    liveUnreadId,
    openReadSeq,
    syncToLive,
  } = useUnreadDivider({
    items,
    unreadCount: conversation?.unreadCount ?? 0,
    serverReadSeq: conversation?.myLastReadSeq ?? null,
    localReadSeq,
    meId: me?.id,
    viewportRef,
    enabled: !anchoring,
  });
  // Перед навигацией стрелкой: переставить плашку на живую границу ДО старта
  // анимации (flushSync — DOM уже в новом состоянии). Плавный скролл
  // (`scroll-jump`) пересчитывает цель каждый кадр по живой геометрии, поэтому
  // к концу анимации плашка на месте, лента отрисована, раскладка не меняется.
  const handleBeforeNavigate = useCallback(() => {
    flushSync(() => syncToLive());
  }, [syncToLive]);

  // Автоподключение наблюдателем/участником при первом сообщении в чужой задаче/письме (#456).
  const joinMutation = useJoinConversation(conversation?.project?.id);
  const canAutoJoin = Boolean(conversation?.readOnly && conversation.canJoin);
  const beforeSendAutoJoin = useCallback(async () => {
    try {
      await joinMutation.mutateAsync(conversationId);
    } catch (err) {
      toast.error(ui.chat.projectSpace.joinDiscussionError);
      throw err;
    }
  }, [conversationId, joinMutation]);

  // Протокол хоста ленты: отправка/правка, submit окна вложений, ↑-правка
  // последнего своего — use-feed-submit.ts.
  const { handleSubmit, handleEditLast } = useFeedSubmit({
    conversationId,
    scope,
    items,
    meId: me?.id,
    beforeSend: canAutoJoin ? beforeSendAutoJoin : undefined,
  });

  const hasMore = (data?.nextCursor ?? null) !== null;
  // Догрузка истории при прокрутке вверх (#307): невидимый sentinel у верха
  // ленты; место читателя при преппенде держит окно ленты (#1133), а загрузку
  // показывает минималистичный спиннер слева от плавающей даты.
  const { topSentinel, loadingOlder } = useHistoryLoader({
    conversationId,
    viewportRef,
    hasMore,
    items,
    enabled: !isLoading && items.length > 0,
  });

  // Рамочное выделение (#132 р.6 — модель Telegram webk: старт «на строке»
  // или откуда угодно в режиме селекта; текст → выход за поверхность →
  // весь пузырь; якорь строк — viewport ленты).
  const box = useBoxSelection({
    scope,
    viewportRef,
    selectableIds: selection.orderedIds,
    selectionActive: selection.selectionActive,
  });

  // Сворачивание пачек прочитанных системных логов в текущей беседе.
  const { segments, toggleSystemPack } = useSystemLogCollapse({
    conversationId,
    items,
    meId: me?.id,
    firstUnreadId,
  });

  const canPin = conversation ? canPostFeed(conversation, me?.id) : true;
  // Окно ленты (#1134): серии — блоки (conversation-blocks.tsx).
  const blocks = useConversationBlocks({
    segments,
    onToggleSystemPack: toggleSystemPack,
    showAuthor,
    firstUnreadId,
    selection,
    conversationId,
    scope,
    hasMore,
    canPin,
  });
  // Плавный подъём ленты при добавлении своего/входящего сообщения у низа (#1525):
  // СТРОГО ДО `useFeedWindow`, чтобы успеть подавить `pinBottom` до прохода геометрии.
  const windowApiRef = useRef<FeedWindowApi | null>(null);
  useFeedEnterMotion({
    items,
    meId: me?.id,
    viewportRef,
    enabled: !anchoring,
    onAfterAppend: () => windowApiRef.current?.afterScroll(),
  });
  const feedWindow = useFeedWindow({
    scope: feedPositionScope(conversationId),
    blocks,
    viewportRef,
    pinBottom: !anchoring,
  });
  const windowApi = feedWindow.api;
  windowApiRef.current = windowApi;
  // Догон входящих (#132, #1569): СТРОГО ПОСЛЕ `useUnreadDivider` и `useFeedWindow`,
  // чтобы в свёрнутом/неактивном окне фоновая подкрутка видела свежую плашку и
  // актуальные высоты и синхронизировала якорь окна через `afterScroll`.
  const handleAfterBgScroll = useCallback(() => {
    windowApiRef.current?.afterScroll();
  }, []);
  const handleRevealUnreadAnchor = useCallback(
    (messageId: string, onReady: (row: HTMLElement | null) => void) => {
      windowApiRef.current?.reveal(messageId, onReady);
    },
    [],
  );
  useIncomingFollow({
    scope,
    items,
    meId: me?.id,
    viewportRef,
    enabled: !anchoring,
    compensateGrowth: false,
    backgroundFollow: true,
    unreadAnchorId: liveUnreadId,
    onAfterBackgroundScroll: handleAfterBgScroll,
    onRevealUnreadAnchor: handleRevealUnreadAnchor,
  });
  // Квитанции просмотров (#102 р.2): seq самой новой видимой строки ленты —
  // IO по строкам, root=скроллер (механика — use-viewport-read.ts); тот же
  // «видел до» двигает локальный знак для границы непрочитанных (#845).
  // Окно переставилось — строки новые, наблюдение начинается заново.
  // На фазе якорения (`anchoring`) квитанции выключены, чтобы не прочитать хвост
  // до прыжка к первому непрочитанному (#1516).
  useFeedViewportRead(conversationId, viewportRef, items, {
    onSeen: markSeen,
    observeKey: `${feedWindow.range.start}:${feedWindow.range.end}`,
    enabled: !conversation?.readOnly && !anchoring,
  });
  // Место чтения (#1135, #1611): пишется, когда ленту не ведёт якорь открытия;
  // при открытии по якорю непрочитанных без ручной прокрутки либо при чтении
  // края непрочитанных вниз место не сохраняется — повторный вход сдвинет новую плашку вверх.
  useFeedPositionMemory({
    userId: me?.id,
    scope: feedPositionScope(conversationId),
    viewportRef,
    items,
    enabled: !anchoring,
    ignoreInitialOffset,
    unreadCount: conversation?.unreadCount ?? 0,
    readSeq: effectiveReadSeq(conversation?.myLastReadSeq ?? null, localReadSeq),
  });

  // Доступ отозван, а событие «исключили меня» потеряно при разрыве канала:
  // перезапрос получает 403/404, библиотека держит прежнюю ленту — она не
  // показывается, вместе с композером (#1051).
  if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
    return (
      <div className="flex h-full items-center justify-center bg-chat-zone">
        <Empty>
          <EmptyTitle>{emptyLabel}</EmptyTitle>
        </Empty>
      </div>
    );
  }

  return (
    <>
      <FeedDropzone
        className="relative flex min-h-0 flex-1 flex-col"
        disabled={Boolean(conversation && isDeactivatedDirect(conversation, me?.id))}
        onFiles={(files) => addFiles(scope, files)}
      >
        {/* Штатный прыжок примитива «в конец» при первых данных не выключается
            (у примитива нет «без дефолта»: undefined — это 'end'). С запомненным
            местом (#1135) его применяют эффекты самого примитива — после
            эффектов всех его детей; восстановление места исполняет проход
            геометрии хозяина окна (`FeedWindowApi.restore`) — ещё позже, тем же
            коммитом до отрисовки, и ставит прокрутку относительно живой строки. */}
        {/* `autoScroll={false}` (#1516): живой автодогон входящих и удержание низа
            ведут `useIncomingFollow`, `useFeedWindow({ pinBottom })` и `ScrollEndResponder`
            с учётом модели внимания; встроенный `autoScroll` примитива не сбрасывает
            внутренний `following-bottom` и телепортировал бы ленту вниз после простоя. */}
        <MessageScrollerProvider autoScroll={false}>
          {/* Якорь — по знаку, снятому на маунте (та же точка, что у плашки).
              Цель передаётся по РЕШЕНИЮ открытия (open.anchoring), а не по
              живому anchoring: страховочный сброс autoScroll по таймауту не
              должен отбирать у якоря цель — он доскроллит, когда данные готовы
              (#880). Сам якорь одноразовый (settled) и ждёт !isFetching.
              С запомненным местом (#1135) ленту ведёт ОДИН якорь — места:
              непрочитанные не якорят, их считает стрелка. */}
          {mountOpen.position ? (
            <FeedPositionAnchor
              position={mountOpen.position}
              items={items}
              isLoading={isLoading}
              viewportRef={viewportRef}
              feedWindow={windowApi}
              onRestored={releaseAnchor}
            />
          ) : mountOpen.anchoring ? (
            <UnreadAnchor
              items={items}
              isLoading={isLoading}
              isFetching={isFetching}
              anchorSeq={openReadSeq}
              meId={me?.id}
              jump={mountOpen.jump}
              viewportRef={viewportRef}
              feedWindow={windowApi}
              onAnchored={releaseAnchor}
            />
          ) : null}
          <ScrollEndResponder scope={scope} viewportRef={viewportRef} feedWindow={windowApi} />
          <JumpResponder
            conversationId={conversationId}
            threadRootId={null}
            itemCount={items.length}
            containerRef={viewportRef}
            feedWindow={windowApi}
            paused={anchoring && mountOpen.jump !== null}
          />
          {/* Браузерное якорение выключено: геометрию держит окно ленты —
              ровно одна компенсация (#1133). */}
          <MessageScroller className="min-h-0 flex-1">
            <MessageScrollerViewport ref={viewportRef} className="[overflow-anchor:none]">
              <MessageScrollerContent
                className={cn(
                  'feed-reveal px-4 pt-2 pb-0',
                  (selection.selectionActive || box.active) && 'select-none',
                )}
              >
                {/* Р.12: скелетоны-полоски УБРАТЫ; 0px-узел FeedLoadingPlaceholder
                    гасит отложенный MutationObserver-прыжок примитива на маунте (#1868),
                    оставляя ленту визуально пустой до feed-reveal (160мс). */}
                {isLoading ? (
                  <FeedLoadingPlaceholder />
                ) : items.length === 0 ? (
                  <div className="flex h-full items-center justify-center">
                    <Empty>
                      <EmptyTitle>{emptyLabel}</EmptyTitle>
                    </Empty>
                  </div>
                ) : (
                  <MessageGroup className="gap-0">
                    {/* Невидимый sentinel истории — первый элемент ленты (#307):
                        у верха подгружает старые страницы без текста в потоке. */}
                    {topSentinel}
                    <FeedWindowBlocks window={feedWindow} blocks={blocks} />
                    {/* Метка просмотров — ВСЕГДА последний элемент ленты
                        (модель Битрикс24); текст фильтруется от автора нижнего
                        сообщения (views-line). Компактный зазор mt-1 (~5px) +
                        резерв высоты плашки держит единый низ во всех лентах. */}
                    <ConversationViewsLine
                      conversationId={conversationId}
                      conversation={conversation}
                      messages={items}
                      className="mt-1"
                    />
                  </MessageGroup>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            {/* Плавающая дата (#997): дата верхней видимой части ленты +
                минималистичный спиннер слева при догрузке истории. */}
            <DayBubble viewportRef={viewportRef} loading={loadingOlder} hasMore={hasMore} />
            {/* Стрелка «вниз»: с непрочитанными — к первому непрочитанному
                (модель Telegram, раунд 4), без — в конец; чип-счётчик
                непрочитанных — #132. */}
            <FeedScrollerButton
              conversationId={conversationId}
              onBeforeNavigate={handleBeforeNavigate}
              firstUnreadId={firstUnreadId}
              viewportRef={viewportRef}
              unreadCount={conversation?.unreadCount ?? 0}
              unread={conversation?.unread ?? null}
              unreadReactionsCount={conversation?.unreadReactionsCount ?? 0}
              unreadMentionsCount={conversation?.unreadMentionsCount ?? 0}
              readOnly={Boolean(conversation?.readOnly)}
              feedWindow={windowApi}
            />
          </MessageScroller>
        </MessageScrollerProvider>
      </FeedDropzone>
      {/* key по conversationId: автофокус композера при входе/смене беседы
        (черновик при этом живёт в stores — не теряется, #87). */}
      {canAutoJoin ? (
        <div className="shrink-0 border-t border-border/60 bg-muted/35 px-3 py-1.5 text-center text-xs text-muted-foreground">
          {conversation?.type === 'task'
            ? ui.chat.projectSpace.readOnlyTaskAutoJoinHint
            : ui.chat.projectSpace.readOnlyLetterAutoJoinHint}
        </div>
      ) : null}
      <ChatComposer
        key={conversationId}
        placeholder={composerPlaceholder}
        focusId={scope}
        conversationId={conversationId}
        projectId={conversation?.project?.id}
        attachmentsEnabled
        pollEnabled={conversation ? canCreatePoll(conversation) : false}
        onEditLast={handleEditLast}
        selection={selectionComposerProps(conversationId, selection)}
        disabledPlaceholder={
          conversation && isDeactivatedDirect(conversation, me?.id)
            ? ui.chat.directUnavailable
            : conversation?.readOnly && !canAutoJoin
              ? conversation.type === 'task'
                ? ui.chat.readOnlyTaskChat
                : ui.chat.readOnlyChat
              : null
        }
        onSubmit={handleSubmit}
        className={composerClassName}
      />
    </>
  );
}
