import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { stripMentionTokens, ui } from '@nodus/contracts';
import { ContextMenu, ContextMenuTrigger } from '@nodus/ui/components/context-menu';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { cachedConversation } from './chat-queries.js';
import {
  MESSAGE_SURFACE_SELECTOR,
  MobileMessageMenuPortal,
  useMobileMessageMenu,
} from './mobile-message-sheet.js';
import {
  MobileMessageGestureOverlay,
  useMobileMessageGestures,
} from './use-mobile-message-gestures.js';
import { useMarkMessageAsResult, useMessageToTask } from './conversation-actions.js';
import { chatMessageUrl } from './messenger-nav.js';
import { useChatDrafts } from './chat-drafts.js';
import { startMessageEdit } from './message-edit.js';
import { focusComposerWhenFree } from './composer-focus.js';
import { useDeleteDialog, useForwardDialog, useUnpinDialog } from './dialog-stores.js';
import { useAddFavorites, useFavoriteIds, useRemoveFavorite } from './favorites-api.js';
import { closeMenuThenRun } from './menu-close.js';
import { buildMessageItems, buildSelectionItems, type MenuItem } from './message-menu-items.js';
import { MessageReplyProvider, type MessageReplyAction } from './message-reply.js';
import { usePinToggle } from './pin-mutations.js';
import { usePollWithdraw } from './poll-mutations.js';
import { quoteIntoThreadScope } from './quote-thread.js';
import { selectionFragmentIn } from './selection-fragment.js';
import { isSystemLogKind } from './system-log-collapse.js';
import { useSelectionStore } from './selection-store.js';
import { useCanModerateMessages } from './use-can-moderate.js';
import { copyMessagesAsText } from './use-selection-keys.js';
import { MessageMenuContextContent } from './viewers-submenu.js';

/**
 * Реестр действий над сообщением (вердикт владельца 2026-09-11, раунд 3 —
 * модель контекстного меню Битрикс24; линия A #87 сняла заглушки): пункты и
 * порядок зафиксированы, «Копировать ссылку»/«В избранное» остаются stub до
 * соответствующих треков. Новая серверная возможность = обработчик в реестре,
 * меню не меняется. В режиме мультивыбора (A6) меню переключается на действия
 * над выделенными (канон tdesktop: Forward Selected / Delete Selected /
 * Clear Selection).
 *
 * «Цитировать фрагмент» (частичная цитата, Replies 2.0 — вердикт 24.09):
 * пункт появляется, когда контекстное меню открыто с несвёрнутым выделением
 * текста внутри этого сообщения (захват — в capture-фазе contextmenu, до
 * открытия меню; «вечный курсор» селекцию не сбрасывает — канон #71).
 *
 * «Кто просмотрел» (раунд 4, спека владельца): ПОДМЕНЮ в группе
 * недеструктивных команд, сразу над «Удалить» — список посмотревших
 * (аватар + ФИО, max-h-56 со скроллом) из message.readBy. Прежний пункт с
 * попапом «мгновенно пропадал» (война фокуса с «вечным курсором»): подменю —
 * часть слоя меню, фокус не воюет. Попап у счётчика «и ещё N» в pill'е
 * просмотров (views-line) не тронут.
 *
 * I5 (файл > 300 строк): не дробится сознательно — это ХОСТ одного жизненного
 * цикла «сообщение → действия»: сторы/мутации/диалоги, захват фрагмента,
 * исполнение пунктов (`runMenuItem`) и контекст второй точки входа (#729)
 * меняются вместе; вынос частей дал бы циклические импорты и дублирование
 * состояния. Состав и порядок пунктов уже вынесены в билдеры
 * (`message-menu-items.ts`), подменю — в `viewers-submenu.tsx`.
 */
// Состав/порядок пунктов — чистые билдеры message-menu-items.ts, подменю
// «Кто просмотрел» — viewers-submenu.tsx; здесь — хост: сторы, мутации,
// захват фрагмента, исполнение пунктов.

export function MessageMenu({
  message,
  mine,
  conversationId,
  scope,
  replyMode = 'quote',
  onOpenThread,
  messagesOfSelection,
  hideFavorite = false,
  inThread = false,
  variant,
  children,
}: {
  message: ChatMessage;
  mine: boolean;
  conversationId: string;
  /** draftKey ленты-владельца (`conversation:<id>` / `feed:<id>` / `thread:<rootId>`). */
  scope: string;
  /** Лента канала: «Ответить» открывает тред (канон), не цитату. */
  replyMode?: 'quote' | 'thread';
  onOpenThread?: (rootId: string) => void;
  /** Выделенные сообщения ленты (меню режима селекта: копировать/удалить). */
  messagesOfSelection?: () => ChatMessage[];
  /** Витрина «Избранного» (#171): звезда внутри — self-reference, пункт скрыт. */
  hideFavorite?: boolean;
  /** Хост — окно обсуждения (тред канала, #968): внутри треда цитата —
   *  легитимный ответ конкретному человеку, тип беседы «канал» её не гасит. */
  inThread?: boolean;
  /** Окно-источник «Избранного» (#237): набор Telegram — только копировать/
   *  переслать/выбрать/удалить; команды ленты не показываются. */
  variant?: 'source-window';
  children: ReactNode;
}) {
  const toTask = useMessageToTask();
  const markResult = useMarkMessageAsResult();
  const queryClient = useQueryClient();
  const pinToggle = usePinToggle(conversationId);
  const pollWithdraw = usePollWithdraw(conversationId);
  const favoriteIds = useFavoriteIds();
  const addFavorites = useAddFavorites();
  const removeFavorite = useRemoveFavorite();
  const canModerate = useCanModerateMessages(conversationId);
  const selectionActive = useSelectionStore((s) => s.scope === scope && s.ids.length > 0);
  const selectedIds = useSelectionStore((s) => (s.scope === scope ? s.ids : EMPTY_IDS));
  const [fragment, setFragment] = useState<string | null>(null);
  /** #273: меню управляемое — closeFirst-пункт закрывает его ЯВНО, а не
   *  через неявный handleSelect Radix. */
  const [menuOpen, setMenuOpen] = useState(false);
  /** Момент открытия меню для проверки срока автозакрытия опроса без Date.now() в рендере. */
  const [menuNow, setMenuNow] = useState(() => Date.now());
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const mobileMenu = useMobileMessageMenu(captureSelection);
  const canMobileReact =
    mobileMenu.enabled &&
    !selectionActive &&
    !isSystemLogKind(message) &&
    message.seq > 0 &&
    !message.deletedAt &&
    variant !== 'source-window';
  const canMobileSwipeReply =
    mobileMenu.enabled &&
    !selectionActive &&
    !isSystemLogKind(message) &&
    message.seq > 0 &&
    !message.deletedAt &&
    variant !== 'source-window' &&
    (replyMode === 'thread' ? Boolean(onOpenThread) : true);
  const mobileGestures = useMobileMessageGestures({
    enabled: mobileMenu.enabled,
    message,
    canReact: canMobileReact,
    canSwipeReply: canMobileSwipeReply,
    onSwipeReply: () => {
      if (replyMode === 'thread') {
        onOpenThread?.(message.threadRootId ?? message.id);
      } else {
        setReply(null);
      }
    },
    longPress: mobileMenu.triggerProps,
  });

  function captureSelection() {
    setMenuNow(Date.now());
    const selection = window.getSelection();
    const trigger = triggerRef.current;
    if (!selection || selection.isCollapsed || !trigger) return setFragment(null);
    const { anchorNode: anchor, focusNode: focus } = selection;
    const inside = Boolean(anchor && focus && trigger.contains(anchor) && trigger.contains(focus));
    // Фрагмент — ТОЛЬКО текст сообщения (#1021): заезд выделения на имя, мету или чип файла игнорируется.
    setFragment(inside ? selectionFragmentIn(trigger) : null);
  }

  function setReply(quoteText?: string | null) {
    useChatDrafts.getState().setReply(scope, message, quoteText);
    focusComposerWhenFree(scope);
    if (quoteText) window.getSelection()?.removeAllRanges();
  }

  /** Серверные id подтверждённых записей выделения (#243): селект хранит
   *  ключи clientMessageId (стабильны через замену темпа), командам нужны
   *  настоящие id. Порядок = порядок выделения (цепочка «Избранного», #171).
   *  Пересчёт В МОМЕНТ клика: между открытием меню и кликом очередь
   *  могла подтвердить летящие. */
  function confirmedSelectionIds(): string[] {
    const byKey = new Map((messagesOfSelection?.() ?? []).map((m) => [m.clientMessageId, m]));
    return selectedIds.flatMap((key) => {
      const item = byKey.get(key);
      return item && item.seq > 0 ? [item.id] : [];
    });
  }

  /** В выделении есть летящие (#243): серверные команды меню серые (гри-аут
   *  без уведомлений, вердикт владельца 07.10). */
  const selectionPending =
    selectedIds.length > 0 && confirmedSelectionIds().length !== selectedIds.length;

  const isFavorite = favoriteIds.has(message.id);
  // Беседа владельца меню — один заход в кэш списка: нужен пункту «Создать
  // задачу» (#252) и правилу #729 «в ленте канала ховер-кнопки «Ответить» нет» (её
  // роль играет постоянная полоса «Обсудить»). Кэш может быть пуст
  // (хост-карточка до загрузки списка) — там канал ловит режим `replyMode`,
  // а тред канала обходит тип через `inThread` (#968).
  const ownerConversation = cachedConversation(queryClient, conversationId);
  const selectedList = messagesOfSelection?.() ?? [];
  const canBulk = selectedList.every((item) => item.kind !== 'poll' && item.kind !== 'system');
  const selection = selectionActive
    ? {
        items: buildSelectionItems({
          hideFavorite,
          favoriteable: canBulk,
          forwardable: canBulk,
          selectionPending,
          onFavoriteSelected: () => {
            // Порядок цепочки = порядок выделения → поток «Избранного» (#171).
            addFavorites.mutate(confirmedSelectionIds());
            useSelectionStore.getState().exit();
          },
          onForwardSelected: () => {
            const ids = confirmedSelectionIds();
            if (ids.length > 0) useForwardDialog.getState().open(conversationId, ids);
          },
          onDeleteSelected: () => {
            const ids = confirmedSelectionIds();
            if (ids.length > 0) useDeleteDialog.getState().ask(conversationId, ids);
          },
          onCopySelected: () => copyMessagesAsText(selectedList),
          onClearSelection: () => useSelectionStore.getState().exit(),
        }),
        showViewers: false,
      }
    : buildMessageItems({
        message,
        mine,
        fragment,
        replyMode,
        isFavorite,
        canModerate,
        hideFavorite,
        variant,
        taskId: ownerConversation?.task?.id,
        now: menuNow,
        actions: {
          reply: () =>
            replyMode === 'thread'
              ? onOpenThread?.(message.threadRootId ?? message.id)
              : setReply(null),
          quoteFragment: () => {
            // #1139: в канале цитата уходит в тред поста, а не в ленту (#1027).
            if (replyMode === 'thread') {
              const { threadRootId, scope: threadScope } = quoteIntoThreadScope(
                message,
                fragment ?? '',
              );
              onOpenThread?.(threadRootId);
              focusComposerWhenFree(threadScope);
              if (fragment) window.getSelection()?.removeAllRanges();
              return;
            }
            setReply(fragment);
          },
          copy: () => {
            navigator.clipboard
              // Упоминания — отображаемым текстом без разметки (#176).
              .writeText(stripMentionTokens(message.text))
              .then(() => toast.success(ui.chat.copied))
              .catch(() => toast.error(ui.common.copyError));
            // «Вечный курсор» (баг #91): меню гасило фокус композера — возвращаем
            // после освобождения оверлей-слоёв (канон #71).
            focusComposerWhenFree(scope);
          },
          edit: () => {
            // Правка (#188): сообщение с вложениями — окно правки (состав +
            // текст); без вложений — прежний инлайн-режим композера.
            startMessageEdit(scope, message);
            focusComposerWhenFree(scope);
          },
          forward: () => useForwardDialog.getState().open(conversationId, [message.id]),
          // #863: «Создать задачу» — всегда единое окно создания с
          // заполнением (не мгновенное создание); карточка после успеха не
          // открывается (вердикт владельца 26.10).
          toTask: () => void toTask(message),
          markResult: (taskId) => markResult.mutate({ taskId, message }),
          pin: () => {
            // Открепление — диалог: курсор вернёт dialog-hosts после закрытия.
            if (message.pinned) return useUnpinDialog.getState().ask(conversationId, message.id);
            pinToggle.pin.mutate(message.id);
            focusComposerWhenFree(scope);
          },
          copyLink: () => {
            // Ссылка на сообщение (#863): открывает беседу/тред и
            // подсвечивает сообщение — тот же deep-link, что в описании задачи.
            const url = `${window.location.origin}${chatMessageUrl(conversationId, message.id, {
              type: ownerConversation?.type,
              threadRootId: message.threadRootId,
            })}`;
            navigator.clipboard
              .writeText(url)
              .then(() => toast.success(ui.common.linkCopied))
              .catch(() => toast.error(ui.common.copyError));
            focusComposerWhenFree(scope);
          },
          favorite: () => {
            if (isFavorite) removeFavorite.mutate(message.id);
            else addFavorites.mutate([message.id]);
            focusComposerWhenFree(scope);
          },
          select: () => useSelectionStore.getState().enter(scope, message.clientMessageId),
          delete: () =>
            useDeleteDialog
              .getState()
              .ask(conversationId, [message.id], message.kind === 'poll' ? 'poll' : 'message'),
          withdrawPollVote: () =>
            !pollWithdraw.isPending && pollWithdraw.mutate({ messageId: message.id }),
        },
      });

  /** #729: ярлык «Ответить» сбоку от пузыря — ВТОРАЯ точка входа пункта
   *  меню. Отдаём потомкам ДЕЙСТВИЕ пункта реестра: подпись и `run`, который
   *  исполняет пункт через `runMenuItem` — тот же путь, что у клика в меню
   *  (disabled/closeFirst не расходятся с ярлыком при новых флагах). Режим
   *  replyMode и фильтры (селект, окно-источник) живут здесь; нет пункта —
   *  нет ярлыка.
   *
   *  Лента канала (replyMode='thread') ярлыка НЕ получает (вердикт админа
   *  12.11.2026): ответ на пост живёт в тредах, и «Ответить» дублировала бы
   *  постоянную полосу «Обсудить» — та же панель, вторая точка входа не
   *  нужна. Окно обсуждения — наоборот (#968, решение владельца 19.11.2026):
   *  ВНУТРИ треда цитата — не дубль «Обсудить», а ответ конкретному
   *  человеку, поэтому тред приходит с `inThread` и тип беседы «канал» его
   *  не гасит. Защита от канала в кэше нужна хостам, которые режим не
   *  передали: без него ярлык появился бы в самой ленте. */
  const replyItem = selection.items.find((item) => item.id === 'reply') ?? null;
  const replyLabel = replyItem?.label ?? null;
  const replyDisabled = replyItem?.disabled ?? true;
  const replyQuotes =
    replyMode !== 'thread' && (inThread || ownerConversation?.type !== 'project_channel');
  // Свежий пункт для стабильного обработчика: значение контекста не должно
  // менять идентичность на каждом рендере меню (иначе плашка ре-рендерится
  // от любого обновления стора/запроса).
  const replyItemRef = useRef<MenuItem | null>(null);
  useEffect(() => {
    replyItemRef.current = replyItem;
  });
  const replyAction = useMemo<MessageReplyAction | null>(
    () =>
      replyQuotes && replyLabel !== null && !replyDisabled
        ? {
            label: replyLabel,
            run: () => replyItemRef.current && runMenuItem(replyItemRef.current, closeMenu),
          }
        : null,
    [replyQuotes, replyLabel, replyDisabled, closeMenu],
  );

  /**
   * Двойной клик по пузырю:
   * - на мобильном/сенсорном экране (#1619) ставит или снимает быструю реакцию `👍`;
   * - на десктопе (#132 р.2) вызывает «Ответить» (по тексту — нативное выделение слова,
   *   по интерактивам и в режиме селекта/каналов — не срабатывает).
   */
  function handleDoubleClick(event: React.MouseEvent) {
    if (mobileMenu.enabled) {
      mobileGestures.onMobileDoubleClick(event);
      return;
    }
    const target = event.target as HTMLElement | null;
    if (replyMode === 'thread' || selectionActive || isSystemLogKind(message) || !target?.closest)
      return;
    if (
      target.closest(
        '[data-slot="message-text"], button, a, input, textarea, [contenteditable="true"]',
      )
    )
      return;
    setReply(null);
  }

  return (
    <ContextMenu
      open={menuOpen}
      onOpenChange={(open) => {
        setMenuOpen(open);
        if (open) setMenuNow(Date.now());
      }}
    >
      <ContextMenuTrigger asChild>
        {/* data-chat-* — координаты для баббла-цитаты выделения
            (selection-quote-bubble): scope/беседа/автор без проп-дрилла. */}
        <span
          ref={triggerRef}
          className="relative block"
          onContextMenuCapture={(event) => {
            // Меню — ТОЛЬКО по поверхности сообщения (пачка C, вердикт
            // 29.09): пузырь/карточка поста/надгробие/стикер. ПКМ по пустому
            // месту строки ленты не открывает меню: стоп для Radix-триггера
            // (его слушатель — фаза бабблинга этого же span), нативное меню
            // браузера не глушим.
            if (!(event.target as HTMLElement | null)?.closest?.(MESSAGE_SURFACE_SELECTOR)) {
              event.stopPropagation();
              return;
            }
            captureSelection();
          }}
          {...mobileGestures.triggerProps}
          onDoubleClick={handleDoubleClick}
          data-chat-message={message.id}
          data-chat-scope={scope}
          data-chat-conversation={conversationId}
          data-chat-reply-mode={replyMode}
        >
          <span ref={mobileGestures.contentRef} className="block">
            <MessageReplyProvider action={replyAction}>{children}</MessageReplyProvider>
          </span>
          {mobileMenu.enabled ? (
            <MobileMessageGestureOverlay
              indicatorRef={mobileGestures.indicatorRef}
              burstKey={mobileGestures.burstKey}
              showSwipeIndicator={canMobileSwipeReply}
            />
          ) : null}
        </span>
      </ContextMenuTrigger>
      <MessageMenuContextContent
        items={selection.items}
        showViewers={selection.showViewers}
        viewers={message.readBy}
        onSelect={(item) => runMenuItem(item, closeMenu)}
      />
      <MobileMessageMenuPortal
        menu={mobileMenu}
        message={message}
        selection={selection}
        onRun={runMenuItem}
      />
    </ContextMenu>
  );
}

const EMPTY_IDS: string[] = [];

/** Единый исполнитель пункта меню: `closeFirst` закрывает меню до действия (#273). */
function runMenuItem(item: MenuItem, closeMenu: () => void) {
  if (item.disabled) return;
  if (!item.closeFirst) return item.run();
  closeMenuThenRun(closeMenu, item.run);
}
