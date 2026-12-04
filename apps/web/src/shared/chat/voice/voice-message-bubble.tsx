import { useCallback, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Loader2, Pause, Play } from 'lucide-react';
import { ui, type ChatMessage, type MessageAttachment, type Paginated } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { api } from '../../api-client.js';
import { useAuthStore } from '../../auth-store.js';
import { shortPersonName } from '../../lib/format.js';
import { chatKeys } from '../chat-keys.js';
import { applyVoiceListenedEvent, retryVoiceTranscript } from './ws-apply-voice.js';
import { formatVoiceDuration } from './voice-format.js';
import { useVoicePlayerStore, type VoiceTrack } from './voice-player-store.js';
import { VoiceTranscriptAction, VoiceTranscriptStatusLine } from './voice-transcript-controls.js';
import { VoiceTranscriptPanel } from './voice-transcript-panel.js';
import { suppressFeedPinOnce } from './voice-transcript-scroll.js';
import { VoiceWaveform } from './voice-waveform.js';

/**
 * Плеер голосового вложения внутри пузыря сообщения (#1172, #1241, канон Telegram):
 * кнопка Play/Pause, плотная интерактивная волна-скруббер, кнопка-чип расшифровки
 * «→A» с плавным раскрытием текста внутри того же пузыря, таймер `tabular-nums`,
 * точка «не прослушано» на входящих и автоматическая очередь соседних голосовых.
 * Переключение скорости `1×/1.5×/2×` вынесено в мини-плеер под шапкой диалога.
 */

function toVoiceTrack(message: ChatMessage, attachment: MessageAttachment): VoiceTrack | null {
  if (!attachment.url) return null;
  return {
    messageId: message.id,
    attachmentId: attachment.id,
    conversationId: message.conversationId,
    threadRootId: message.threadRootId,
    authorName: shortPersonName(message.author.displayName),
    url: attachment.url,
    durationMs: attachment.durationMs ?? 0,
    waveform: attachment.waveform ?? null,
  };
}

/** Сборка хронологической очереди голосовых текущей ленты для автоперехода. */
function buildConversationVoiceQueue(
  messages: readonly ChatMessage[] | undefined,
  current: VoiceTrack,
): VoiceTrack[] {
  if (!messages || messages.length === 0) return [current];
  const queue: VoiceTrack[] = [];
  for (const item of messages) {
    if (item.deletedAt) continue;
    for (const att of item.attachments) {
      if (att.kind !== 'voice') continue;
      const track = toVoiceTrack(item, att);
      if (track) queue.push(track);
    }
  }
  return queue.length > 0 ? queue : [current];
}

export function VoiceMessageBubble({
  message,
  attachment,
  mine,
}: {
  message: ChatMessage;
  attachment: MessageAttachment;
  mine: boolean;
}) {
  const queryClient = useQueryClient();
  /** Свёрнуто по умолчанию (вердикт владельца 04.12.2026, #1241). */
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const transcriptPanelId = useId();
  const groupRef = useRef<HTMLDivElement | null>(null);

  const isActive = useVoicePlayerStore((s) => s.active?.attachmentId === attachment.id);
  const playing = useVoicePlayerStore((s) => s.active?.attachmentId === attachment.id && s.playing);
  const loading = useVoicePlayerStore((s) => s.active?.attachmentId === attachment.id && s.loading);
  const hasError = useVoicePlayerStore(
    (s) => s.active?.attachmentId === attachment.id && s.error !== null,
  );
  const activeTimeMs = useVoicePlayerStore((s) =>
    s.active?.attachmentId === attachment.id ? s.currentTimeMs : 0,
  );
  const activeDurationMs = useVoicePlayerStore((s) =>
    s.active?.attachmentId === attachment.id ? s.durationMs : 0,
  );
  const savedTimeMs = useVoicePlayerStore((s) => s.positions[attachment.id] ?? 0);

  const durationMs = Math.max(activeDurationMs, attachment.durationMs ?? 0);
  const currentTimeMs = isActive ? activeTimeMs : savedTimeMs;
  const progress = durationMs > 0 ? Math.min(1, currentTimeMs / durationMs) : 0;
  const unlistened = !mine && attachment.listened === false;

  const markListenedIfNeeded = useCallback(
    (track: VoiceTrack) => {
      // Находим сообщение в кэше треда (если автопереход идёт в треде) или ленты (#1172).
      const primaryKey = track.threadRootId
        ? chatKeys.thread(track.conversationId, track.threadRootId)
        : chatKeys.messages(track.conversationId);
      const primaryFeed = queryClient.getQueryData<Paginated<ChatMessage>>(primaryKey);
      const fallbackFeed = track.threadRootId
        ? queryClient.getQueryData<Paginated<ChatMessage>>(chatKeys.messages(track.conversationId))
        : undefined;
      const targetMsg =
        track.messageId === message.id
          ? message
          : (primaryFeed?.items.find((item) => item.id === track.messageId) ??
            fallbackFeed?.items.find((item) => item.id === track.messageId));
      const targetAtt = targetMsg?.attachments.find((a) => a.id === track.attachmentId);
      if (!targetMsg || !targetAtt || targetAtt.listened !== false) return;
      // Своё голосовое не отправляем на /listened (в т.ч. при автопереходе по очереди).
      const meId = useAuthStore.getState().user?.id ?? null;
      if (
        (targetMsg.id === message.id && mine) ||
        (meId !== null && targetMsg.author.id === meId)
      ) {
        return;
      }

      // Оптимистично гасим точку в кэше до ответа сервера (I4).
      applyVoiceListenedEvent(queryClient, {
        conversationId: track.conversationId,
        messageId: track.messageId,
      });
      void api(`/chat/conversations/${track.conversationId}/messages/${track.messageId}/listened`, {
        method: 'POST',
        body: {},
      }).catch(() => undefined);
    },
    [message, mine, queryClient],
  );

  const handleToggle = useCallback(() => {
    const track = toVoiceTrack(message, attachment);
    if (!track) return;
    const key = message.threadRootId
      ? chatKeys.thread(message.conversationId, message.threadRootId)
      : chatKeys.messages(message.conversationId);
    const cached = queryClient.getQueryData<Paginated<ChatMessage>>(key);
    const queue = buildConversationVoiceQueue(cached?.items, track);
    useVoicePlayerStore.getState().toggle(track, queue, markListenedIfNeeded);
  }, [attachment, markListenedIfNeeded, message, queryClient]);

  const handleSeek = useCallback(
    (fraction: number) => {
      const targetMs = Math.round(fraction * durationMs);
      useVoicePlayerStore.getState().seek(attachment.id, targetMs);
    },
    [attachment.id, durationMs],
  );

  const handleToggleTranscript = useCallback(() => {
    setTranscriptOpen((open) => {
      // При сворачивании не даём `pinBottom` сдвигать верхний/средний пузырь.
      if (open) suppressFeedPinOnce(groupRef.current);
      return !open;
    });
  }, []);

  /** Оптимистичный повтор расшифровки при `failed` (I4, #1241). */
  const handleRetryTranscript = useCallback(() => {
    void retryVoiceTranscript(queryClient, {
      conversationId: message.conversationId,
      messageId: message.id,
      attachmentId: attachment.id,
      previousStatus: attachment.transcriptStatus ?? 'failed',
      previousText: attachment.transcriptText ?? null,
    });
  }, [
    attachment.id,
    attachment.transcriptStatus,
    attachment.transcriptText,
    message.conversationId,
    message.id,
    queryClient,
  ]);

  const transcriptStatus = attachment.transcriptStatus;
  const transcriptText = attachment.transcriptText ?? null;
  const hasTranscriptText =
    transcriptStatus === 'ready' &&
    typeof transcriptText === 'string' &&
    transcriptText.trim().length > 0;

  const displayTime =
    isActive || currentTimeMs > 0
      ? `${formatVoiceDuration(currentTimeMs)} / ${formatVoiceDuration(durationMs)}`
      : formatVoiceDuration(durationMs);

  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={ui.chat.voice}
      className="flex w-full min-w-[232px] flex-col py-0.5"
    >
      <div className="flex w-full items-center gap-2.5">
        <button
          type="button"
          onClick={handleToggle}
          disabled={!attachment.url}
          aria-label={playing ? ui.chat.voicePause : ui.chat.voicePlay}
          title={playing ? ui.chat.voicePause : ui.chat.voicePlay}
          className={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-full transition-opacity',
            'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            'hover:opacity-90 disabled:opacity-50',
            mine ? 'bg-bubble-out-accent text-bubble-out' : 'bg-info text-primary-foreground',
          )}
        >
          {loading ? (
            <Loader2 className="size-4 animate-spin" strokeWidth={2} />
          ) : playing ? (
            <Pause className="size-4 fill-current" strokeWidth={1.75} />
          ) : (
            <Play className="ml-0.5 size-4 fill-current" strokeWidth={1.75} />
          )}
        </button>

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <VoiceWaveform
                peaks={attachment.waveform}
                progress={progress}
                durationMs={durationMs}
                onSeek={handleSeek}
                onTogglePlay={handleToggle}
                surface={mine ? 'outgoing' : 'incoming'}
                disabled={!attachment.url}
              />
            </div>

            <VoiceTranscriptAction
              status={transcriptStatus}
              text={transcriptText}
              mine={mine}
              expanded={transcriptOpen}
              panelId={transcriptPanelId}
              onToggle={handleToggleTranscript}
              onRetry={handleRetryTranscript}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span
              className={cn(
                'flex shrink-0 items-center gap-1.5 font-mono text-[11px] leading-none tabular-nums',
                mine ? 'text-bubble-out-accent' : 'text-muted-foreground',
              )}
            >
              {hasError ? (
                <span role="status" className="flex items-center gap-1 font-sans text-destructive">
                  <AlertCircle className="size-3 shrink-0" />
                  {ui.chat.voiceLoadError}
                </span>
              ) : (
                <>
                  <span>{displayTime}</span>
                  {unlistened ? (
                    <svg
                      viewBox="0 0 6 6"
                      className="size-[6px] shrink-0 text-info"
                      role="img"
                      aria-label={ui.chat.voiceUnlistened}
                    >
                      <title>{ui.chat.voiceUnlistened}</title>
                      <circle cx="3" cy="3" r="3" fill="currentColor" />
                    </svg>
                  ) : null}
                </>
              )}
            </span>

            {!hasError ? (
              <VoiceTranscriptStatusLine
                status={transcriptStatus}
                text={transcriptText}
                mine={mine}
                onRetry={handleRetryTranscript}
              />
            ) : null}
          </div>
        </div>
      </div>

      {hasTranscriptText && transcriptOpen ? (
        <VoiceTranscriptPanel id={transcriptPanelId} text={transcriptText} mine={mine} />
      ) : null}
    </div>
  );
}
