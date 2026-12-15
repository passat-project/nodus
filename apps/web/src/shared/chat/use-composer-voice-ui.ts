import { useCallback, type RefObject } from 'react';

import { EMPTY_DRAFT, useChatDrafts } from './chat-drafts.js';
import type { ComposerSubmit } from './composer-submit.js';
import { useForwardPending } from './forward-pending.js';
import { useComposerVoice } from './use-composer-voice.js';
import type { RichChatFieldHandle } from './use-rich-chat-effects.js';

/** Голосовой ввод с распознаванием (#1300): аудио → текст для поля. */
export type ComposerVoiceTranscribe = (
  file: File,
  durationMs: number,
  signal?: AbortSignal,
) => Promise<string | null>;

/**
 * UI-связка голоса композера (#1300): запись/удержание через
 * `useComposerVoice`, а распознанный текст дописывается в поле. Вынесено из
 * `chat-composer.tsx` (I5): композер не растёт от голосового режима.
 */
export function useComposerVoiceUi({
  focusId,
  onSubmit,
  requestScrollEnd,
  attachmentsEnabled,
  voiceTranscribe,
  formattingEnabled,
  inputRef,
  richHandleRef,
  syncCaret,
}: {
  focusId: string;
  onSubmit: (submit: ComposerSubmit) => void;
  requestScrollEnd: () => void;
  attachmentsEnabled: boolean;
  voiceTranscribe?: ComposerVoiceTranscribe;
  formattingEnabled: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  richHandleRef: RefObject<RichChatFieldHandle | null>;
  /** Синхронизация каретки автокомплита упоминаний/стикеров после вставки. */
  syncCaret?: (el: HTMLTextAreaElement) => void;
}) {
  const draft = useChatDrafts((state) => state.drafts[focusId] ?? EMPTY_DRAFT);
  const setText = useChatDrafts((state) => state.setText);
  const pending = useForwardPending((state) => state.pendings[focusId] ?? null);

  const onTranscribed = useCallback(
    (transcript: string) => {
      const trimmed = transcript.trim();
      if (!trimmed) return;
      if (formattingEnabled && richHandleRef.current) {
        richHandleRef.current.insertText(trimmed);
        window.requestAnimationFrame(() => richHandleRef.current?.focus());
        return;
      }
      const current = useChatDrafts.getState().drafts[focusId]?.text ?? '';
      const next = current.trim().length > 0 ? `${current.trimEnd()} ${trimmed}` : trimmed;
      setText(focusId, next);
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(next.length, next.length);
        syncCaret?.(el);
      });
    },
    [focusId, formattingEnabled, inputRef, richHandleRef, setText, syncCaret],
  );

  const voice = useComposerVoice({
    focusId,
    draft,
    draftMentions: draft.mentions ?? [],
    onSubmit,
    requestScrollEnd,
    voiceTranscribe,
    onTranscribed,
  });
  const voiceAllowed =
    (attachmentsEnabled || voiceTranscribe !== undefined) &&
    draft.edit === null &&
    pending === null &&
    voice.mode !== 'uploading';
  return { voice, voiceAllowed };
}
