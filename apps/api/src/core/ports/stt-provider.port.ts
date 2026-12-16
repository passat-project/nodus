/**
 * Точка расширения распознавания речи (Speech-to-Text, I13, #1241).
 *
 * Изолирует потребителей (`chat` в #1241, будущий голосовой ввод ИИ-ассистента
 * в #898) от конкретного движка/транспорта (локальный ONNX CUDA `GigaAM v3`,
 * `llama-swap`, whisper.cpp и т.д.). При выключенном профиле `ai-stt`
 * подставляется `NoopSttProvider` (I10).
 */
export const STT_PROVIDER = Symbol('STT_PROVIDER');

/** Входные данные аудиопотока в памяти для распознавания речи. */
export interface SttTranscribeInput {
  /** Байты аудиофайла в памяти (без временных файлов на диске). */
  audio: Buffer;
  /** Нормализованный MIME-тип аудио (например `audio/webm`, `audio/ogg`, `audio/mp4`). */
  mime: string;
  /** Имя файла для multipart-части (с расширением для корректного детекта ffmpeg). */
  filename: string;
  /** Код языка ISO-639-1 (по умолчанию `ru`). */
  language?: string;
}

/** Результат распознавания речи провайдером STT. */
export interface SttTranscribeResult {
  /** Распознанный текст с пунктуацией (пустая строка — в записи тишина/шум). */
  text: string;
  /** Язык, определённый движком (ISO-639-1), если возвращён сервером. */
  detectedLanguage?: string;
  /** Фактическая длительность запроса распознавания (мс, метрика). */
  durationMs: number;
}

/** Контракт сменного STT-провайдера. */
export interface SttProvider {
  /** Доступно ли распознавание речи в текущей конфигурации сервера. */
  isAvailable(): boolean;
  /** Выполнить распознавание (блокирующе ждёт общего слота STT). */
  transcribe(input: SttTranscribeInput): Promise<SttTranscribeResult>;
  /** Неблокирующий захват общего слота (HTTP-путь ассистента). */
  tryAcquire(): boolean;
  /** Освободить слот, захваченный `tryAcquire`. */
  release(): void;
  /** Распознавание при уже захваченном слоте (после `tryAcquire`). Только внутренний контракт: внешние потребители обязаны использовать `transcribe`, иначе обходится сериализация GPU. */
  transcribeHeld(input: SttTranscribeInput): Promise<SttTranscribeResult>;
}
