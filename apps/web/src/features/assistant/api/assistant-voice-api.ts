import {
  ASSISTANT_VOICE_LIMITS,
  assistantTranscriptionResponseSchema,
  ErrorCode,
  isAssistantVoiceMimeSupported,
  normalizeAudioMime,
  type AssistantTranscriptionResponse,
} from '@nodus/contracts';

import { ApiError, apiUpload } from '../../../shared/api-client.js';

/**
 * Голосовой ввод ассистента (#1300): multipart `durationMs` + file ДО файла
 * (канон @fastify/multipart), ответ — текст для поля запроса.
 */
export async function transcribeAssistantVoice(file: File, durationMs: number): Promise<string> {
  const mime = normalizeAudioMime(file.type);
  if (!isAssistantVoiceMimeSupported(mime)) {
    throw new ApiError(ErrorCode.ASSISTANT_VOICE_UNSUPPORTED, 'Unsupported audio MIME', 415);
  }
  if (file.size > ASSISTANT_VOICE_LIMITS.maxBytes) {
    throw new ApiError(ErrorCode.ASSISTANT_VOICE_TOO_LARGE, 'Audio exceeds size limit', 413);
  }
  if (durationMs > ASSISTANT_VOICE_LIMITS.maxDurationMs) {
    throw new ApiError(ErrorCode.ASSISTANT_VOICE_TOO_LONG, 'Audio exceeds duration limit', 422);
  }
  const form = new FormData();
  form.append('durationMs', String(Math.max(0, Math.round(durationMs))));
  form.append('file', file);
  const response = await apiUpload<AssistantTranscriptionResponse>('/assistant/transcribe', form, {
    mswBypassIfLive: 'assistant',
    // Клиент не должен ждать STT дольше серверного таймаута + запаса.
    signal: AbortSignal.timeout(120_000),
  });
  return assistantTranscriptionResponseSchema.parse(response).text.trim();
}
