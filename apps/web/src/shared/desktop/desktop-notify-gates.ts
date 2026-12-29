import type { QueryClient } from '@tanstack/react-query';
import type { ConversationListItem } from '@nodus/contracts';

import { api, ApiError } from '../api-client.js';
import { chatKeys } from '../chat/chat-keys.js';
import { isConversationEffectivelyMuted, isConversationSoundOnly } from '../chat/conversations.js';
import { shouldSuppressDesktopChatPopup } from '../notifications/notification-delivery-prefs.js';
import type { PopupGateReason } from './popup-diagnostics.js';

/** Результат проверки флагов беседы перед показом десктоп-попапа (#2021). */
export type DesktopMemberGateResult =
  | { allowed: true; silentSound: boolean; convType: ConversationListItem['type'] | undefined }
  | { allowed: false; reason: PopupGateReason; detail?: string };

/**
 * Единая проверка флагов беседы для живого десктоп-попапа (`chat.message_sent`, #2021):
 * DND, пауза фокуса, матрица категорий, `following=false` для папок проектов,
 * `muted`/`mutedUntil` с пробитием `@упоминанием`/прямым `reply`, `snoozed` и `muteMode='sound_only'`.
 */
export function evaluateDesktopMemberGates(params: {
  conv: ConversationListItem | null | undefined;
  conversationType?: ConversationListItem['type'];
  urgent: boolean;
  mentionedMe: boolean;
  isReplyToMe: boolean;
  threadRootId: string | null;
  companyTimeZone?: string;
}): DesktopMemberGateResult {
  const convType = params.conversationType ?? params.conv?.type;
  const effectivelyMuted = isConversationEffectivelyMuted(params.conv);
  const silentSound = !params.urgent && isConversationSoundOnly(params.conv);
  if (!params.urgent) {
    if (
      shouldSuppressDesktopChatPopup({
        conversationType: convType,
        urgent: params.urgent,
        mentionedMe: params.mentionedMe,
        isReplyToMe: params.isReplyToMe,
        threadRootId: params.threadRootId,
        timeZone: params.companyTimeZone,
      })
    ) {
      return { allowed: false, reason: 'muted', detail: 'prefs' };
    }
    if (
      convType === 'project_node' &&
      params.conv?.following === false &&
      !params.mentionedMe &&
      !params.isReplyToMe
    ) {
      return { allowed: false, reason: 'muted', detail: 'unfollowed' };
    }
    const breaksMute = params.mentionedMe || (params.isReplyToMe && convType !== 'direct');
    if (effectivelyMuted && !breaksMute) {
      return { allowed: false, reason: 'muted' };
    }
    if (params.conv?.snoozed) {
      return { allowed: false, reason: 'snoozed' };
    }
  }
  return { allowed: true, silentSound, convType };
}

/**
 * Догружает состояние беседы при холодном кэше десктоп-оболочки (`GET /chat/conversations/:id`, #2021),
 * чтобы флаги `muted`/`mutedUntil`/`snoozed`/`following`/`muteMode` соблюдались до захода в Мессенджер.
 */
export async function fetchConversationForPopup(
  queryClient: QueryClient,
  conversationId: string,
): Promise<ConversationListItem | null> {
  try {
    return await queryClient.fetchQuery<ConversationListItem | null>({
      queryKey: chatKeys.conversationLookup(conversationId),
      queryFn: async () => {
        try {
          const direct = await api<ConversationListItem>(`/chat/conversations/${conversationId}`);
          return direct && typeof direct.id === 'string' ? direct : null;
        } catch (err) {
          // Кэшируем `null` только на явный 404/400 (согласованно с `useConversationLookup`):
          // временный 5xx или обрыв сети не должен помечать живую беседу как удалённую.
          if (err instanceof ApiError && (err.status === 404 || err.status === 400)) return null;
          throw err;
        }
      },
      staleTime: 60_000,
    });
  } catch {
    return null;
  }
}
