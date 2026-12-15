import { z } from 'zod';

/**
 * Голосовой ввод ассистента (#1300): аудио распознаётся self-hosted STT и
 * возвращается текстом для поля запроса. Лимиты общие для клиента и сервера:
 * клиент отсекает заведомо неподходящую запись до отправки, сервер проверяет
 * те же значения авторитетно.
 */
export const ASSISTANT_VOICE_LIMITS = {
  /** Потолок аудио в памяти STT-конвейера: 5 минут WAV 16 кГц моно (~9,6 МБ) + запас. */
  maxBytes: 12 * 1024 * 1024,
  /** Голосовой запрос ассистента — не длиннее 5 минут. */
  maxDurationMs: 5 * 60 * 1000,
  /** Белый список аудио-MIME (базовый тип без codecs-параметров). */
  mimeTypes: [
    'audio/webm',
    'audio/ogg',
    'audio/mp4',
    'audio/mpeg',
    'audio/wav',
    'audio/aac',
    'audio/x-m4a',
  ],
} as const;

/** Нормализует MIME до базового типа (`audio/webm;codecs=opus` → `audio/webm`). */
export function normalizeAudioMime(raw: string | null | undefined): string {
  return (raw ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** Поддерживается ли аудио-MIME голосовым вводом ассистента. */
export function isAssistantVoiceMimeSupported(raw: string | null | undefined): boolean {
  return (ASSISTANT_VOICE_LIMITS.mimeTypes as readonly string[]).includes(normalizeAudioMime(raw));
}

/** Ответ распознавания: текст, который подставляется в поле запроса. */
export const assistantTranscriptionResponseSchema = z.object({
  text: z.string(),
});
export type AssistantTranscriptionResponse = z.infer<typeof assistantTranscriptionResponseSchema>;
