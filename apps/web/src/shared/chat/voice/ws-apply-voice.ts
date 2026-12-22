import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ui,
  type ChatMessage,
  type MessageLookupResult,
  type Paginated,
  type VoiceTranscribeRetryResult,
  type VoiceTranscriptStatus,
} from '@nodus/contracts';

import { api } from '../../api-client.js';
import { useAuthStore } from '../../auth-store.js';
import { currentSessionEpoch } from '../../lib/session-epoch.js';
import { registerSessionReset } from '../../session-reset.js';
import { chatKeys } from '../chat-keys.js';

/**
 * Нормализация личного флага `listened` у голосовых вложений при локальной
 * вставке broadcast-события `chat.message_sent` (#1172): сервер шлёт общий
 * payload с `listened: false`, поэтому для автора ставим `true`, для
 * остальных участников оставляем `false` (горит точка «не прослушано»).
 */
export function normalizeSentVoiceListened(
  message: ChatMessage,
  meId: string | null = useAuthStore.getState().user?.id ?? null,
): ChatMessage {
  if (!message.attachments.some((a) => a.kind === 'voice')) return message;
  const mine = meId !== null && message.author.id === meId;
  let changed = false;
  const attachments = message.attachments.map((a) => {
    if (a.kind !== 'voice' || a.listened === mine) return a;
    changed = true;
    return { ...a, listened: mine };
  });
  return changed ? { ...message, attachments } : message;
}

/**
 * Локальное применение `chat.voice_listened` (#1172): гасит точку «не прослушано»
 * у голосового сообщения в ленте и открытых тредах без рефетча.
 * Вынесено из `ws-apply.ts` (I5).
 */
export function applyVoiceListenedEvent(
  queryClient: QueryClient,
  payload: { conversationId: string; messageId: string },
): void {
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(payload.conversationId) },
    (old) => {
      if (!old) return old;
      let hit = false;
      const items = old.items.map((m) => {
        if (m.id !== payload.messageId) return m;
        let touched = false;
        const attachments = m.attachments.map((a) => {
          if (a.kind !== 'voice' || a.listened === true) return a;
          touched = true;
          return { ...a, listened: true };
        });
        if (!touched) return m;
        hit = true;
        return { ...m, attachments };
      });
      return hit ? { ...old, items } : old;
    },
  );
}

/**
 * Локальное применение `chat.voice_transcribed` и оптимистичного retry (#1241):
 * патчит `transcriptStatus` и `transcriptText` конкретного вложения в ленте и
 * открытых тредах беседы на месте без рефетча.
 */
export function applyVoiceTranscribedEvent(
  queryClient: QueryClient,
  payload: {
    conversationId: string;
    messageId: string;
    attachmentId: string;
    transcriptStatus: VoiceTranscriptStatus;
    transcriptText: string | null;
  },
): void {
  queryClient.setQueriesData<Paginated<ChatMessage>>(
    { queryKey: chatKeys.messages(payload.conversationId) },
    (old) => {
      if (!old) return old;
      let hit = false;
      const items = old.items.map((m) => {
        if (m.id !== payload.messageId) return m;
        let touched = false;
        const attachments = m.attachments.map((a) => {
          if (a.id !== payload.attachmentId) return a;
          if (
            a.transcriptStatus === payload.transcriptStatus &&
            a.transcriptText === payload.transcriptText
          ) {
            return a;
          }
          touched = true;
          return {
            ...a,
            transcriptStatus: payload.transcriptStatus,
            transcriptText: payload.transcriptText,
          };
        });
        if (!touched) return m;
        hit = true;
        return { ...m, attachments };
      });
      return hit ? { ...old, items } : old;
    },
  );
}

/**
 * Оптимистичный повтор транскрибации голосового после ошибки (`failed` → `pending`,
 * I4, #1241): мгновенно переводит карточку в `pending`, отправляет идемпотентный
 * `POST .../transcribe`, применяет серверный статус либо откатывает кэш с тостом.
 */
export function retryVoiceTranscript(
  queryClient: QueryClient,
  target: {
    conversationId: string;
    messageId: string;
    attachmentId: string;
    previousStatus: VoiceTranscriptStatus;
    previousText: string | null;
  },
): Promise<void> {
  applyVoiceTranscribedEvent(queryClient, {
    conversationId: target.conversationId,
    messageId: target.messageId,
    attachmentId: target.attachmentId,
    transcriptStatus: 'pending',
    transcriptText: null,
  });
  return api<VoiceTranscribeRetryResult>(
    `/chat/conversations/${target.conversationId}/messages/${target.messageId}/attachments/${target.attachmentId}/transcribe`,
    { method: 'POST', body: {} },
  )
    .then((res) => {
      applyVoiceTranscribedEvent(queryClient, {
        conversationId: target.conversationId,
        messageId: target.messageId,
        attachmentId: target.attachmentId,
        transcriptStatus: res.transcriptStatus,
        transcriptText: res.transcriptText ?? null,
      });
    })
    .catch(() => {
      applyVoiceTranscribedEvent(queryClient, {
        conversationId: target.conversationId,
        messageId: target.messageId,
        attachmentId: target.attachmentId,
        transcriptStatus: target.previousStatus,
        transcriptText: target.previousText,
      });
      toast.error(ui.chat.voiceTranscript.retryError);
    });
}

/** Очередь отложенных lookup-запросов расшифровки голосовых для дедупликации и отмены при logout (#1711). */
const voiceLookupTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Отменяет все запланированные lookup-таймеры расшифровок при выходе/смене аккаунта. */
export function resetVoiceTranscriptLookups(): void {
  for (const timer of voiceLookupTimers.values()) clearTimeout(timer);
  voiceLookupTimers.clear();
}

registerSessionReset(() => {
  resetVoiceTranscriptLookups();
});

/**
 * Точечно дотягивает текст расшифровки одного голосового сообщения через
 * `/messages/lookup` со случайным джиттером (150–650 мс) без перезапроса 100
 * сообщений ленты и без потери текста в старой истории или тредах (#1711).
 */
export function scheduleVoiceTranscriptLookup(
  queryClient: QueryClient,
  target: {
    conversationId: string;
    messageId: string;
    attachmentId: string;
  },
  onFallback: () => void,
): void {
  const key = `${target.conversationId}:${target.messageId}:${target.attachmentId}`;
  if (voiceLookupTimers.has(key)) return;
  const epoch = currentSessionEpoch();
  const delayMs = 150 + Math.floor(Math.random() * 500);
  const timer = setTimeout(() => {
    voiceLookupTimers.delete(key);
    if (epoch !== currentSessionEpoch()) return;
    void api<MessageLookupResult>(
      `/chat/conversations/${target.conversationId}/messages/lookup?ids=${encodeURIComponent(target.messageId)}`,
    )
      .then((res) => {
        if (epoch !== currentSessionEpoch()) return;
        const msg = res.items.find((item) => item.id === target.messageId);
        const att = msg?.attachments.find((item) => item.id === target.attachmentId);
        if (att && att.transcriptStatus) {
          applyVoiceTranscribedEvent(queryClient, {
            conversationId: target.conversationId,
            messageId: target.messageId,
            attachmentId: target.attachmentId,
            transcriptStatus: att.transcriptStatus,
            transcriptText: att.transcriptText ?? null,
          });
        } else {
          onFallback();
        }
      })
      .catch(() => {
        if (epoch === currentSessionEpoch()) onFallback();
      });
  }, delayMs);
  voiceLookupTimers.set(key, timer);
}
