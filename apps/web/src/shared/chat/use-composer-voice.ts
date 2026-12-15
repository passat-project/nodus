import { useCallback, useRef } from 'react';
import { ASSISTANT_VOICE_LIMITS, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import type { ChatDraft, PendingAttachment } from './chat-drafts.js';
import { toWireText, type DraftMention } from './composer-mention-registry.js';
import type { ComposerSubmit } from './composer-submit.js';
import { uploadVoiceAttachment } from './upload-attachment.js';
import { useVoiceHold } from './voice/use-voice-hold.js';
import { useVoiceRecorder } from './voice/use-voice-recorder.js';

/** Действие записи в композере: голосовое вложение или распознавание текста. */
export type ComposerVoiceAction = 'send' | 'transcribe';

/**
 * Связка записи голосового сообщения с отправкой композера (#1172):
 * вынесено из `chat-composer.tsx` (I5). Берёт на себя финализацию записи,
 * загрузку `kind='voice'` с волной и длительностью и отправку через штатный
 * конвейер композера (с сохранением опциональной подписи и цитаты ответа).
 * Режим распознавания (#1300) вместо вложения отдаёт аудио в STT и вставляет
 * текст в поле через `onTranscribed`.
 */
export function useComposerVoice({
  focusId,
  draft,
  draftMentions,
  onSubmit,
  requestScrollEnd,
  voiceTranscribe,
  onTranscribed,
}: {
  focusId: string;
  draft: ChatDraft;
  draftMentions: DraftMention[];
  onSubmit: (submit: ComposerSubmit) => void;
  requestScrollEnd: () => void;
  /** Голосовой ввод с распознаванием (#1300): аудио → текст, без вложения. */
  voiceTranscribe?: (file: File, durationMs: number) => Promise<string | null>;
  /** Куда положить распознанный текст (в поле запроса хоста). */
  onTranscribed?: (text: string) => void;
}) {
  const recorder = useVoiceRecorder(
    focusId,
    voiceTranscribe ? ASSISTANT_VOICE_LIMITS.maxDurationMs : undefined,
    voiceTranscribe ? ui.chat.voiceMaxDurationAssistant : undefined,
  );
  const busyRef = useRef(false);

  const sendVoice = useCallback(async (): Promise<void> => {
    if (busyRef.current || recorder.mode === 'uploading') return;
    busyRef.current = true;
    // Переводим панель в «отправляем» ДО prepareFinish: декодирование и
    // сборка файла не должны мигать на экране состоянием черновика (#1301).
    recorder.setUploading(true);
    try {
      // Собираем файл без удаления черновика: при ошибке сети/сервера запись
      // остаётся в композере и пользователь может повторить отправку (#1172).
      const finished = await recorder.prepareFinish();
      if (!finished) {
        recorder.setUploading(false);
        return;
      }
      if (voiceTranscribe) {
        if (!onTranscribed) {
          recorder.setUploading(false);
          return;
        }
        try {
          const transcript =
            (await voiceTranscribe(finished.file, finished.durationMs))?.trim() ?? '';
          if (transcript.length > 0) {
            // Текст вставляется в поле; отправку подтверждает сотрудник.
            onTranscribed(transcript);
            recorder.discard();
          } else {
            // Пустая/тихая запись: тост показал хост, черновик оставляем для решения.
            recorder.setUploading(false);
          }
        } catch {
          toast.error(ui.chat.voiceTranscribeError);
          recorder.setUploading(false);
        }
        return;
      }
      const attachment = await uploadVoiceAttachment(finished.file, {
        durationMs: finished.durationMs,
        waveform: finished.waveform,
      });
      const pendingVoice: PendingAttachment = {
        localId: attachment.id,
        fileName: attachment.name,
        mime: attachment.mime,
        size: attachment.size,
        progress: 1,
        status: 'ready',
        attachment,
        objectUrl: null,
      };
      const wireText = toWireText(draft.text, draftMentions).trim();
      onSubmit({
        text: wireText,
        attachments: [pendingVoice],
        reply: draft.reply,
        edit: null,
        urgent: draft.urgent,
      });
      recorder.discard();
      requestScrollEnd();
    } catch {
      toast.error(ui.chat.uploadFailed);
      recorder.setUploading(false);
    } finally {
      busyRef.current = false;
    }
  }, [
    draft.reply,
    draft.text,
    draft.urgent,
    draftMentions,
    onTranscribed,
    onSubmit,
    recorder,
    requestScrollEnd,
    voiceTranscribe,
  ]);

  const voiceAction: ComposerVoiceAction = voiceTranscribe ? 'transcribe' : 'send';

  // Удержание микрофона на телефоне (#1301): старт/отправка/отмена/замок.
  const hold = useVoiceHold({
    onStart: recorder.start,
    onSend: sendVoice,
    onDiscard: recorder.discard,
    onHint: () => toast.info(ui.chat.voiceHoldHint),
  });

  return {
    ...recorder,
    hold,
    voiceAction,
    hasDraft: recorder.mode === 'paused' && recorder.draft !== null,
    isRecording: recorder.mode === 'recording',
    isUploading: recorder.mode === 'uploading',
    sendVoice,
  };
}
