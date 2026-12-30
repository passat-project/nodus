import type { QueryClient } from '@tanstack/react-query';
import {
  chatMessageSentPayloadSchema,
  ui,
  type ConversationListItem,
  type PopupPriority,
} from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { isUserActive } from '../attention/attention-store.js';
import { isModalLayerOpen } from '../attention/modal-layers.js';
import { withoutPatronymic } from '../lib/format.js';
import { currentSessionEpoch } from '../lib/session-epoch.js';
import { cachedConversation } from '../chat/chat-queries.js';
import { getOpenConversation, isOpenConversationAtBottom } from '../chat/open-conversation.js';
import { isOpenThreadAtBottom, isOpenThreadMatch } from '../chat/open-thread.js';
import { threadNotifyAllowed } from '../chat/thread-notify-gate.js';
import { getOwnReadWatermark } from '../socket/read-sync.js';
import { shouldSuppressDesktopChatPopup } from '../notifications/notification-delivery-prefs.js';
import {
  desktopFlashTaskbar,
  desktopLogPopupDecision,
  desktopShowPopup,
  isDesktopShell,
} from './desktop-bridge.js';
import { evaluateDesktopMemberGates, fetchConversationForPopup } from './desktop-notify-gates.js';
import { recordPopupDecision, type PopupGateReason } from './popup-diagnostics.js';
import { popupHeading } from './popup-heading.js';
import {
  redactedPopupPreview,
  redactedPopupTitle,
  shouldMaskDesktopPopup,
} from './popup-privacy.js';
import { rememberPopupTarget } from './popup-targets.js';
import {
  formatBridgeError,
  formatIncomingPopupPreview,
  rawId,
  resolveAvatarUrl,
} from './desktop-notify-format.js';

export { resolveAvatarUrl };

/**
 * Попапы десктоп-оболочки по WS-событию chat.message_sent (ADR-0019): правила
 * тишины — ЗДЕСЬ, в веб-приложении (оболочка — только исполнитель дисплея).
 * Свои сообщения не звенят. Смотрю в открытую беседу (окно на виду, в фокусе,
 * беседа открыта) — ПОЛНАЯ тишина, включая «Важное» (#300, вердикт владельца
 * 15.10; зеркало Slack/Telegram: сообщение и так на экране); «Важное»
 * пробивает только «Заглушено» (отметка «Посмотреть позже» не глушит, #1960). Ответы в трэдах —
 * только наблюдателям/@упомянутым (канон раунда 3, #300). С #650 попапы —
 * единственный канал уведомлений (браузерный opt-in удалён): в оболочке они
 * показываются всегда по этим правилам тишины.
 *
 * Модальный слой (#809): беседа под просмотрщиком/окном не «открыта» даже при
 * активном вводе — попап приходит (гейт `getOpenConversation`, ADR-0038).
 * Каждое решение гейта и исход доставки пишутся в диагностику (#811).
 */
export function notifyDesktopMessage(payload: unknown, queryClient: QueryClient): void {
  const parsed = chatMessageSentPayloadSchema.safeParse(payload);
  const message = parsed.success ? parsed.data.message : undefined;
  // id для журнала — из сырого payload, даже если схема не сошлась.
  const ids = {
    messageId: message?.id ?? rawId(payload, 'messageId'),
    conversationId: parsed.success ? parsed.data.conversationId : rawId(payload, 'conversationId'),
  };
  if (!isDesktopShell()) {
    record(ids, 'not_shell');
    return;
  }
  if (!parsed.success || !message) {
    record(ids, 'invalid_payload', 'schema');
    return;
  }
  const { conversationId, conversationType, urgent, mentionedUserIds, masked } = parsed.data;
  // Сужаем один раз: вложенная showPopup не сохраняет narrowing `message`
  // (сообщение схемы опционально).
  const incoming = message;
  const rawMeId = useAuthStore.getState().user?.id ?? null;
  if (rawMeId === null) {
    record(ids, 'muted', 'unauthenticated');
    return;
  }
  const meId: string = rawMeId;
  const sessionEpoch = currentSessionEpoch();
  if (incoming.author.id === meId) {
    record(ids, 'own');
    return;
  }
  // Системные логи и служебные блоки переходов не показывают десктоп-попап (#733).
  if (incoming.kind && incoming.kind !== 'text' && incoming.kind !== 'poll') {
    record(ids, 'muted');
    return;
  }
  // #771, #1624: сообщение уже прочитано на этом/другом устройстве (read-событие
  // обогнало live-путь или пришло до холодного кэша беседы) — проверяем и кэш,
  // и локальный `ownReadWatermark`.
  const cached = cachedConversation(queryClient, conversationId);
  const watermarkSeq = getOwnReadWatermark(conversationId)?.upToSeq ?? 0;
  if (Math.max(cached?.myLastReadSeq ?? 0, watermarkSeq) >= incoming.seq) {
    record(ids, 'read');
    return;
  }

  // Модель Telegram (фидбек 08.10) + вердикт 15.10 + модель внимания (#770) +
  // прокрутка вверх (#1460): тишина, только когда пользователь ДЕЙСТВИТЕЛЬНО
  // смотрит в самый низ этой беседы/треда (зона автодогона — новое сообщение
  // сразу на экране). Если прокрутил вверх выше зоны автодогона — попап
  // приходит с флагом `inActiveChat: true` (оболочка схлопывает его в одно окно).
  const active = isUserActive();
  const modalOpen = isModalLayerOpen();
  const lookingAtChat = isLookingAtMessage(conversationId, incoming.threadRootId);
  const lookingAtBottom = isLookingAtMessageBottom(conversationId, incoming.threadRootId);
  if (active && !modalOpen && lookingAtBottom) {
    record(ids, 'looking');
    return;
  }
  const inActiveChat = active && !modalOpen && lookingAtChat && !lookingAtBottom;
  const passDetail = !active
    ? 'inactive'
    : modalOpen
      ? 'overlay'
      : inActiveChat
        ? 'scrolled_up'
        : 'other_conversation';

  const mentionedMe = mentionedUserIds.includes(meId) || mentionedUserIds.includes('all');
  const isReplyToMe = incoming.reply?.author?.id === meId;
  const companyTimeZone = useAuthStore.getState().user?.companyTimezone;

  function proceedAfterConversation(conv: ConversationListItem | null | undefined): void {
    const gate = evaluateDesktopMemberGates({
      conv,
      conversationType,
      urgent,
      mentionedMe,
      isReplyToMe,
      threadRootId: incoming.threadRootId,
      companyTimeZone,
    });
    if (!gate.allowed) {
      record(ids, gate.reason, gate.detail);
      return;
    }
    if (incoming.threadRootId !== null) {
      void threadNotifyAllowed(
        queryClient,
        meId,
        conversationId,
        incoming.threadRootId,
        mentionedUserIds,
      ).then((allowed) => {
        if (currentSessionEpoch() !== sessionEpoch || useAuthStore.getState().user?.id !== meId) {
          return;
        }
        if (!allowed) {
          record(ids, 'thread_wait');
          return;
        }
        const freshReadSeq = Math.max(
          cachedConversation(queryClient, conversationId)?.myLastReadSeq ?? 0,
          getOwnReadWatermark(conversationId)?.upToSeq ?? 0,
        );
        if (freshReadSeq >= incoming.seq) {
          record(ids, 'read');
          return;
        }
        showPopup(gate.silentSound, gate.convType);
      });
      return;
    }
    showPopup(gate.silentSound, gate.convType);
  }

  // Холодный кэш беседы (#2021): догружаем состояние беседы по `GET /chat/conversations/:id`,
  // чтобы `muted`/`mutedUntil`/`following`/`muteMode` никогда не игнорировались.
  if (!cached && !urgent) {
    if (
      conversationType &&
      shouldSuppressDesktopChatPopup({
        conversationType,
        urgent,
        mentionedMe,
        isReplyToMe,
        threadRootId: incoming.threadRootId,
        timeZone: companyTimeZone,
      })
    ) {
      record(ids, 'muted', 'prefs');
      return;
    }
    void fetchConversationForPopup(queryClient, conversationId).then((fetched) => {
      if (currentSessionEpoch() !== sessionEpoch || useAuthStore.getState().user?.id !== meId) {
        return;
      }
      const freshReadSeq = Math.max(
        fetched?.myLastReadSeq ?? 0,
        cachedConversation(queryClient, conversationId)?.myLastReadSeq ?? 0,
        getOwnReadWatermark(conversationId)?.upToSeq ?? 0,
      );
      if (freshReadSeq >= incoming.seq) {
        record(ids, 'read');
        return;
      }
      if (
        isUserActive() &&
        !isModalLayerOpen() &&
        isLookingAtMessageBottom(conversationId, incoming.threadRootId)
      ) {
        record(ids, 'looking');
        return;
      }
      proceedAfterConversation(fetched);
    });
    return;
  }

  proceedAfterConversation(cached);

  function showPopup(
    silentSound: boolean,
    convType: ConversationListItem['type'] | undefined,
  ): void {
    // Приоритет карточки в стеке оболочки (#1624, #1677):
    // urgent > high (direct / @упоминание / прямой reply на моё сообщение) > medium.
    const priority: PopupPriority = urgent
      ? 'urgent'
      : mentionedMe || isReplyToMe || convType === 'direct'
        ? 'high'
        : 'medium';
    // Гейт пропустил: пользователь не «смотрит в беседу» — фиксируем почему
    // (иначе успешный попап не отличить от «тишины без следа»).
    record(ids, 'not_active', passDetail);
    const hideContent = shouldMaskDesktopPopup(masked);
    if (hideContent) {
      void desktopShowPopup(
        {
          id: incoming.id,
          conversationId,
          threadRootId: incoming.threadRootId ?? undefined,
          title: redactedPopupTitle(urgent),
          preview: redactedPopupPreview('generic'),
          messageSeq: incoming.seq,
          urgent,
          priority,
          canReply: false,
          ...(inActiveChat ? { inActiveChat: true } : {}),
        },
        silentSound ? { silentSound: true } : undefined,
      )
        .then((delivery) => {
          record(ids, delivery === 'sent' ? 'sent' : 'rejected', delivery);
        })
        .catch((error: unknown) => {
          record(ids, 'rejected', formatBridgeError(error));
        });
      void desktopFlashTaskbar(urgent);
      return;
    }
    const { preview, previewAttachment } = formatIncomingPopupPreview(incoming);

    // Цель быстрого ответа (#1077, #1677): тип беседы, тред и seq сообщения — ответ из попапа
    // уходит туда же, куда ответ из интерфейса, даже при холодном кэше.
    rememberPopupTarget(incoming.id, {
      userId: meId,
      conversationId,
      conversationType: convType ?? null,
      threadRootId: incoming.threadRootId,
      messageId: incoming.id,
      seq: incoming.seq,
    });
    // Откуда сообщение (#1080): группа/канал/задача — название беседы в
    // заголовке, автор — перед текстом.
    const heading = popupHeading(queryClient, {
      conversationId,
      threadRootId: incoming.threadRootId,
      authorName: incoming.author.displayName,
    });
    void desktopShowPopup(
      {
        id: incoming.id,
        conversationId,
        // Клик по попапу раскрывает окно треда, если попап об ответе в нём (#300).
        threadRootId: incoming.threadRootId ?? undefined,
        title: heading.title || withoutPatronymic(incoming.author.displayName),
        avatarUrl: resolveAvatarUrl(incoming.author.avatarUrl),
        preview: heading.byline ? ui.desktop.popupByline(heading.byline, preview) : preview,
        previewAttachment,
        messageSeq: incoming.seq,
        urgent,
        priority,
        canReply: true,
        ...(inActiveChat ? { inActiveChat: true } : {}),
      },
      silentSound ? { silentSound: true } : undefined,
    )
      .then((delivery) => {
        record(ids, delivery === 'sent' ? 'sent' : 'rejected', delivery);
      })
      .catch((error: unknown) => {
        record(ids, 'rejected', formatBridgeError(error));
      });
    void desktopFlashTaskbar(urgent);
  }
}

/** «Смотрю на сообщение» (#1072): корневое — открыта беседа (лента);
 *  ответ в треде — открыто окно ИМЕННО этого треда. Лента канала ответов
 *  треда не показывает — «нахожусь в канале» больше не глушит тред. */
function isLookingAtMessage(conversationId: string, threadRootId: string | null): boolean {
  if (threadRootId !== null) {
    return isOpenThreadMatch({ conversationId, threadRootId });
  }
  return getOpenConversation() === conversationId;
}

/** Находится ли читатель у самого низа открытой беседы/треда (#1460):
 *  только у низа автодогон показывает новое сообщение и даёт тишину. */
function isLookingAtMessageBottom(conversationId: string, threadRootId: string | null): boolean {
  if (threadRootId !== null) {
    return isOpenThreadAtBottom({ conversationId, threadRootId });
  }
  return isOpenConversationAtBottom(conversationId);
}

function record(
  ids: { messageId: string | null; conversationId: string | null },
  reason: PopupGateReason,
  detail?: string,
): void {
  const decision = {
    messageId: ids.messageId,
    conversationId: ids.conversationId,
    reason,
    ...(detail === undefined ? {} : { detail }),
  };
  // Журнал в вебе (панель ?wsdebug=1) + строка в логе оболочки (#811):
  // в оболочке URL не принимает query, поэтому лог — основной путь владельца.
  recordPopupDecision(decision);
  desktopLogPopupDecision(decision);
}
