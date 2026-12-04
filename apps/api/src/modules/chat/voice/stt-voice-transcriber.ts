import { Inject, Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';

import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { STT_PROVIDER, type SttProvider } from '../../../core/ports/stt-provider.port.js';
import { MAX_VOICE_BYTES } from '../messages/attachments.constants.js';
import type {
  TranscribeVoiceInput,
  TranscribeVoiceResult,
  VoiceTranscriberPort,
} from './voice-transcriber.port.js';

/** Маппинг MIME-типа голосового в расширение файла для корректного детекта ffmpeg в STT. */
const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/aac': 'aac',
};

/** Потоковое чтение `Readable` в `Buffer` с жёстким потолком размера (защита от OOM). */
async function readStreamBounded(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.byteLength;
    if (total > maxBytes) {
      stream.destroy();
      throw new Error(`Voice file exceeds maximum allowed size (${maxBytes} bytes)`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Адаптер `VoiceTranscriberPort` поверх `FILE_STORAGE` и `STT_PROVIDER` (#1241, I13):
 * потоково читает аудио из объектного хранилища прямо в память (`Buffer`, без
 * временных файлов на диске) и передаёт в сменный STT-провайдер ядра.
 */
@Injectable()
export class SttVoiceTranscriber implements VoiceTranscriberPort {
  constructor(
    @Inject(STT_PROVIDER) private readonly stt: SttProvider,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {}

  isAvailable(): boolean {
    return this.stt.isAvailable();
  }

  async transcribe(input: TranscribeVoiceInput): Promise<TranscribeVoiceResult> {
    const content = await this.storage.get(input.fileId);
    if (!content) {
      throw new Error(`Voice file not found in storage: ${input.fileId}`);
    }
    if (content.size > MAX_VOICE_BYTES) {
      content.stream.destroy();
      throw new Error(`Voice file too large for transcription (${content.size} bytes)`);
    }

    const audio = await readStreamBounded(content.stream, MAX_VOICE_BYTES);
    const mime = input.mime || content.mime || 'audio/webm';
    const ext = MIME_TO_EXT[mime.split(';')[0]!.trim().toLowerCase()] ?? 'webm';
    const result = await this.stt.transcribe({
      audio,
      mime,
      filename: `voice.${ext}`,
      language: input.language ?? 'ru',
    });

    return {
      text: result.text,
      detectedLanguage: result.detectedLanguage,
      transcriptionMs: result.durationMs,
    };
  }
}
