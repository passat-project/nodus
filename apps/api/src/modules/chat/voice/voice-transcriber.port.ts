import { Injectable } from '@nestjs/common';

/**
 * Точка расширения для транскрибации голосовых сообщений (I13, #1172).
 *
 * Позволяет позже подключить локальный self-hosted движок (faster-whisper /
 * whisper.cpp в соседнем Docker-контейнере, I11) или внешний провайдер по API
 * без изменения контрактов, контроллеров и доменной логики чата.
 */
export const VOICE_TRANSCRIBER = Symbol('VOICE_TRANSCRIBER');

/** Входные данные для распознавания речи из аудиофайла хранилища. */
export interface TranscribeVoiceInput {
  /** Идентификатор файла в хранилище (`file_objects.id`). */
  fileId: string;
  /** Нормализованный MIME-тип аудио (например `audio/webm`, `audio/ogg`). */
  mime: string;
  /** Известная длительность записи в миллисекундах (если определена). */
  durationMs: number | null;
  /** Предпочтительный язык распознавания (ISO-639-1, по умолчанию `ru`). */
  language?: string;
}

/** Результат распознавания речи. */
export interface TranscribeVoiceResult {
  /** Распознанный текст (пустая строка — в записи тишина или речь не найдена). */
  text: string;
  /** Язык, определённый движком (ISO-639-1), если доступен. */
  detectedLanguage?: string;
  /** Длительность распознавания на STT-сервере в миллисекундах (метрика, #1241). */
  transcriptionMs?: number;
}

/** Контракт сменного провайдера транскрибации голосовых сообщений. */
export interface VoiceTranscriberPort {
  /** Доступна ли транскрибация в текущей конфигурации сервера. */
  isAvailable(): boolean;
  /** Выполнить расшифровку аудиофайла в текст. */
  transcribe(input: TranscribeVoiceInput): Promise<TranscribeVoiceResult>;
}

/**
 * Дефолтная реализация точки расширения до подключения движка распознавания:
 * честно сообщает, что транскрибация выключена.
 */
@Injectable()
export class DisabledVoiceTranscriber implements VoiceTranscriberPort {
  isAvailable(): boolean {
    return false;
  }

  transcribe(): Promise<TranscribeVoiceResult> {
    return Promise.reject(new Error('Voice transcription provider is not configured'));
  }
}
