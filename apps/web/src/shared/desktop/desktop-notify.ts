import type { QueryClient } from '@tanstack/react-query';
import {
  chatMessageSentPayloadSchema,
  stripMentionTokens,
  stripRichTextToPlain,
  ui,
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
import { recordPopupDecision, type PopupGateReason } from './popup-diagnostics.js';
import { popupHeading } from './popup-heading.js';
import {
  redactedPopupPreview,
  redactedPopupTitle,
  shouldMaskDesktopPopup,
} from './popup-privacy.js';
import { rememberPopupTarget } from './popup-targets.js';

/**
 * Попапы десктоп-оболочки по WS-событию chat.message_sent (ADR-0019): правила
 * тишины — ЗДЕСЬ, в веб-приложении (оболочка — только исполнитель дисплея).
 * Свои сообщения не звенят. Смотрю в открытую беседу (окно на виду, в фокусе,
 * беседа открыта) — ПОЛНАЯ тишина, включая «Важное» (#300, вердикт владельца
 * 15.10; зеркало Slack/Telegram: сообщение и так на экране); «Важное»
 * пробивает только «Заглушено» и «Посмотреть позже». Ответы в трэдах —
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
  const convType = conversationType ?? cached?.type;
  const effectivelyMuted =
    Boolean(cached?.muted) ||
    (cached?.mutedUntil != null && Date.parse(cached.mutedUntil) > Date.now());
  const silentSound = !urgent && cached?.muteMode === 'sound_only';

  if (!urgent) {
    // DND, пауза фокуса и матрица категорий пушей (#2021): единые правила с вебом и Web Push.
    if (
      shouldSuppressDesktopChatPopup({
        conversationType: convType,
        urgent,
        mentionedMe,
        isReplyToMe,
        threadRootId: incoming.threadRootId,
      })
    ) {
      record(ids, 'muted', 'prefs');
      return;
    }
    // Папка проекта с выключенной подпиской `following=false`: пропускаем обычные сообщения (#2021).
    if (
      convType === 'project_node' &&
      cached?.following === false &&
      !mentionedMe &&
      !isReplyToMe
    ) {
      record(ids, 'muted', 'unfollowed');
      return;
    }
    // `@упоминания` и прямые `reply` в групповых/рабочих чатах пробивают mute (#2021).
    const breaksMute = mentionedMe || (isReplyToMe && convType !== 'direct');
    if (effectivelyMuted && !breaksMute) {
      record(ids, 'muted');
      return;
    }
    if (cached?.snoozed) {
      record(ids, 'snoozed');
      return;
    }
  }

  // Ответ в трэде — гейт наблюдателя (асинхронный: холодный кэш состояний
  // трэдов догоняется одним запросом; корневые сообщения идут синхронно).
  if (message.threadRootId !== null) {
    void threadNotifyAllowed(
      queryClient,
      meId,
      conversationId,
      message.threadRootId,
      mentionedUserIds,
    ).then((allowed) => {
      if (currentSessionEpoch() !== sessionEpoch || useAuthStore.getState().user?.id !== meId) {
        return;
      }
      if (!allowed) {
        record(ids, 'thread_wait');
        return;
      }
      // Повторная проверка после await (#1624): за время HTTP-запроса могли прочитать.
      const freshReadSeq = Math.max(
        cachedConversation(queryClient, conversationId)?.myLastReadSeq ?? 0,
        getOwnReadWatermark(conversationId)?.upToSeq ?? 0,
      );
      if (freshReadSeq >= incoming.seq) {
        record(ids, 'read');
        return;
      }
      showPopup();
    });
    return;
  }
  showPopup();

  function showPopup(): void {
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
          record(
            ids,
            'rejected',
            typeof error === 'string'
              ? error
              : error instanceof Error
                ? error.message
                : 'bridge_error',
          );
        });
      void desktopFlashTaskbar(urgent);
      return;
    }
    // Превью: текст сообщения; без текста — метка вложения («Фотография»),
    // попап красит её акцентом (модель Telegram, фидбек 08.10).
    const attachments = incoming.attachments ?? [];
    const text = (
      incoming.textFormat === 'markdown'
        ? stripRichTextToPlain(incoming.text)
        : stripMentionTokens(incoming.text)
    ).trim();
    let preview: string;
    let previewAttachment = false;
    if (text) {
      preview = text.slice(0, 200);
    } else if (attachments.length > 0) {
      preview = attachmentLabel(attachments, ui.desktop);
      previewAttachment = true;
    } else {
      preview = ui.chat.notificationEmpty;
    }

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
        // Tauri `invoke` реджектит СЕРИАЛИЗОВАННЫМ значением `Err`: для
        // `Err("invalid_payload")` это строка, не Error (tauri core.js /
        // ipc/protocol.rs). Код причины обязан доехать до журнала.
        record(
          ids,
          'rejected',
          typeof error === 'string'
            ? error
            : error instanceof Error
              ? error.message
              : 'bridge_error',
        );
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

/** id из сырого payload (только для журнала; никаких имён/текста). */
function rawId(payload: unknown, key: string): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

/** Метка вложения для превью попапа: вид носителя + число (как Telegram).
 *  Голосовое — по `kind`, а не по `previewKind`: серверная классификация
 *  относит весь звук к медиапросмотрщику (`video`), и без этой ветки
 *  голосовое подписывалось «Видеозаписью» (#1293). */
function attachmentLabel(
  attachments: { kind: string; previewKind?: string; mime: string }[],
  t: typeof ui.desktop,
): string {
  const first = attachments[0];
  if (!first) return t.attachmentFile;
  const mime = first.mime.toLowerCase();
  const label =
    first.kind === 'sticker'
      ? t.attachmentSticker
      : first.kind === 'voice'
        ? ui.chat.voice
        : first.previewKind === 'image'
          ? attachments.length > 1
            ? t.attachmentImages
            : t.attachmentImage
          : first.previewKind === 'video'
            ? t.attachmentVideo
            : first.previewKind === 'pdf'
              ? t.attachmentPdf
              : first.previewKind === 'office'
                ? t.attachmentOffice
                : mime.startsWith('audio/')
                  ? t.attachmentAudio
                  : t.attachmentFile;
  return attachments.length > 1 ? `${label} ×${attachments.length}` : label;
}

/** Аватар для мини-UI попапа: окно живёт в tauri-origine (index.html), поэтому
 * ОТНОСИТЕЛЬНЫЙ подписанный путь `/api/v1/files/…` там не резолвится (img →
 * onError → инициалы). Абсолютизируем против origin портала — exp/sig
 * сохраняются, CSP мини-UI `img-src https: http:` пускает (#880, замечание
 * валидатора). Уже абсолютный URL не меняется; null/undefined — инициалы. */
export function resolveAvatarUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, window.location.origin).href;
  } catch {
    return undefined;
  }
}
