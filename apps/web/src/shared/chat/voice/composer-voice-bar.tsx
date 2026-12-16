import type { ComposerVoiceAction } from '../use-composer-voice.js';
import type { VoiceHoldState } from './voice-hold-gesture.js';
import { VoiceHoldBar } from './voice-hold-bar.js';
import { VoiceDraftBar, VoiceLiveBar } from './voice-composer-bar.js';
import type { VoiceRecordingDraft } from './voice-recorder-engine.js';

/** Состояние голосовой строки композера (#1301). */
export type ComposerVoiceBarMode = 'hold' | 'live' | 'draft' | 'input';

export interface ComposerVoiceBarInput {
  durationMs: number;
  liveLevels: readonly number[];
  draft: VoiceRecordingDraft | null;
  isRecording: boolean;
  isUploading: boolean;
  hasDraft: boolean;
  voiceAction?: ComposerVoiceAction;
  hold: { state: VoiceHoldState };
  pause: () => Promise<void>;
  discard: () => void;
  sendVoice: () => Promise<void>;
}

/**
 * Какую строку показать в композере: удержание, живую запись, черновик или
 * обычный ввод. Голосовые состояния взаимоисключающие и занимают одну строку.
 */
export function resolveComposerVoiceBarMode(
  voice: Pick<ComposerVoiceBarInput, 'isRecording' | 'isUploading' | 'hasDraft' | 'draft' | 'hold'>,
): ComposerVoiceBarMode {
  const holdPhase = voice.hold.state.phase;
  if (holdPhase === 'holding') return 'hold';
  if (voice.isRecording) return 'live';
  if (voice.isUploading) return voice.draft ? 'draft' : 'live';
  if (voice.hasDraft) return 'draft';
  if (holdPhase === 'locked') return 'live';
  return 'input';
}

/** Голосовая строка композера (вынесена из `chat-composer.tsx`, I5). */
export function ComposerVoiceBar({ voice }: { voice: ComposerVoiceBarInput }) {
  const mode = resolveComposerVoiceBarMode(voice);
  if (mode === 'hold') {
    return <VoiceHoldBar durationMs={voice.durationMs} hold={voice.hold.state} />;
  }
  if (mode === 'live') {
    return (
      <VoiceLiveBar
        durationMs={voice.durationMs}
        liveLevels={voice.liveLevels}
        uploading={voice.isUploading}
        pauseEnabled={voice.isRecording}
        sendEnabled={voice.isRecording}
        voiceAction={voice.voiceAction}
        onPause={() => void voice.pause()}
        onDiscard={voice.discard}
        onSend={() => void voice.sendVoice()}
      />
    );
  }
  if (mode === 'draft' && voice.draft) {
    return (
      <VoiceDraftBar
        draft={voice.draft}
        uploading={voice.isUploading}
        voiceAction={voice.voiceAction}
        onDiscard={voice.discard}
        onSend={() => void voice.sendVoice()}
      />
    );
  }
  return null;
}
