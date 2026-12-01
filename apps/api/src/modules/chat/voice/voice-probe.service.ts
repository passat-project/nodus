import { Inject, Injectable } from '@nestjs/common';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PinoLogger } from 'nestjs-pino';

import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { defaultVideoTools, type VideoTools } from '../messages/video-thumbnail.js';
import { isVoiceDurationAllowed, parseAudioProbe, type AudioProbe } from './voice-validation.js';

const AUDIO_PROBE_TIMEOUT_MS = 10_000;

/** Результат серверной проверки голосового файла через `ffprobe`. */
export type VoiceProbeOutcome =
  | { status: 'ok'; probe: AudioProbe }
  | { status: 'invalid'; reason: 'no_audio_stream' | 'too_long' }
  | { status: 'unavailable' };

/**
 * Серверная проверка голосового вложения через `ffprobe` (#1172):
 * проверяет, что загруженный файл действительно содержит аудиопоток и не
 * превышает лимит 10 минут + допуск, с защитой `-protocol_whitelist file`
 * (security #250). Если бинарь `ffprobe` отсутствует на dev-хосте, честно
 * возвращает `unavailable`, чтобы не блокировать локальную разработку.
 */
@Injectable()
export class VoiceProbeService {
  private readonly tools: VideoTools;

  constructor(
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(VoiceProbeService.name);
    this.tools = defaultVideoTools();
  }

  /** Проверить сохранённый в хранилище аудиофайл через `ffprobe`. */
  async probeStoredFile(
    fileId: string,
    tools: VideoTools = this.tools,
  ): Promise<VoiceProbeOutcome> {
    if (typeof this.storage.get !== 'function') {
      return { status: 'unavailable' };
    }
    const dir = await mkdtemp(path.join(tmpdir(), 'nodus-voice-'));
    const filePath = path.join(dir, 'input.audio');
    try {
      const content = await this.storage.get(fileId);
      if (!content) return { status: 'unavailable' };
      await pipeline(content.stream, createWriteStream(filePath));
      const { stdout } = await tools.run(
        tools.ffprobe,
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          filePath,
        ],
        AUDIO_PROBE_TIMEOUT_MS,
      );
      let json: unknown;
      try {
        json = JSON.parse(stdout);
      } catch {
        return { status: 'invalid', reason: 'no_audio_stream' };
      }
      const probe = parseAudioProbe(json);
      if (!probe) {
        return { status: 'invalid', reason: 'no_audio_stream' };
      }
      if (!isVoiceDurationAllowed(probe.durationMs)) {
        return { status: 'invalid', reason: 'too_long' };
      }
      return { status: 'ok', probe };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      const msg = error instanceof Error ? error.message : String(error);
      if (code === 'ENOENT' || /ENOENT/i.test(msg)) {
        this.logger.debug(
          { fileId },
          'ffprobe недоступен в окружении — используем метаданные клиента',
        );
        return { status: 'unavailable' };
      }
      // ffprobe вернул ненулевой код выхода на битом/не-аудио контейнере.
      this.logger.warn({ fileId, err: error }, 'ffprobe отклонил загруженный аудиофайл');
      return { status: 'invalid', reason: 'no_audio_stream' };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
