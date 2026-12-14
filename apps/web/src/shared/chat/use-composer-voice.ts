import { useCallback } from 'react';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import type { ChatDraft, PendingAttachment } from './chat-drafts.js';
import { toWireText, type DraftMention } from './composer-mention-registry.js';
import type { ComposerSubmit } from './composer-submit.js';
import { uploadVoiceAttachment } from './upload-attachment.js';
import { useVoiceHold } from './voice/use-voice-hold.js';
import { useVoiceRecorder } from './voice/use-voice-recorder.js';

/**
 * Связка записи голосового сообщения с отправкой композера (#1172):
 * вынесено из `chat-composer.tsx` (I5). Берёт на себя финализацию записи,
 * загрузку `kind='voice'` с волной и длительностью и отправку через штатный
 * конвейер композера (с сохранением опциональной подписи и цитаты ответа).
 */
export function useComposerVoice({
  focusId,
  draft,
  draftMentions,
  onSubmit,
  requestScrollEnd,
}: {
  focusId: string;
  draft: ChatDraft;
  draftMentions: DraftMention[];
  onSubmit: (submit: ComposerSubmit) => void;
  requestScrollEnd: () => void;
}) {
  const recorder = useVoiceRecorder(focusId);

  const sendVoice = useCallback(async (): Promise<void> => {
    if (recorder.mode === 'uploading') return;
    // Собираем файл без удаления черновика: при ошибке сети/сервера запись
    // остаётся в композере и пользователь может повторить отправку (#1172).
    const finished = await recorder.prepareFinish();
    if (!finished) return;
    recorder.setUploading(true);
    try {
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
    }
  }, [draft.reply, draft.text, draft.urgent, draftMentions, onSubmit, recorder, requestScrollEnd]);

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
    hasDraft: recorder.mode === 'paused' && recorder.draft !== null,
    isRecording: recorder.mode === 'recording',
    isUploading: recorder.mode === 'uploading',
    sendVoice,
  };
}
