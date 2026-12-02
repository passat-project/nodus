import { Inject, Injectable } from '@nestjs/common';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PinoLogger } from 'nestjs-pino';

import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { VOICE_WAVEFORM_BARS } from '../messages/attachments.constants.js';
import { defaultVideoTools, type VideoTools } from '../messages/video-thumbnail.js';
import {
  computeWaveformFromPcm16,
  isVoiceDurationAllowed,
  parseAudioProbe,
  type AudioProbe,
} from './voice-validation.js';

const AUDIO_PROBE_TIMEOUT_MS = 10_000;
/** Ограничение конкурентных процессов ffprobe/ffmpeg в HTTP-пути (security #1172). */
const DEFAULT_MAX_CONCURRENT_PROBES = 3;
const DEFAULT_MAX_QUEUED_PROBES = 6;
/** Ограничение памяти декодера ffmpeg (256 МиБ) и длительности PCM-выгрузки (10 мин + 10 с). */
const FFMPEG_MAX_ALLOC = '268435456';
const FFMPEG_MAX_SECONDS = '610';

/** Результат серверной проверки голосового файла через `ffprobe` (и опционально `ffmpeg`). */
export type VoiceProbeOutcome =
  | { status: 'ok'; probe: AudioProbe; waveform: number[] | null }
  | { status: 'invalid'; reason: 'no_audio_stream' | 'too_long' }
  | { status: 'busy' }
  | { status: 'unavailable' };

/** Параметры серверной пробы голосового файла. */
export interface VoiceProbeOptions {
  /** Вычислить серверную волну через `ffmpeg`, если клиент её не прислал или прислал битой. */
  needWaveform?: boolean;
  /** Инъекция бинарей (для unit-тестов). */
  tools?: VideoTools;
}

/**
 * Серверная проверка голосового вложения через `ffprobe` и расчёт волны через `ffmpeg` (#1172):
 * - проверяет наличие аудиопотока и лимит 10 мин + допуск (`-protocol_whitelist file`,
 *   `-probesize 1M`, `-analyzeduration 2M`);
 * - ограничивает параллелизм семафором (защита CPU и `/tmp` от всплеска загрузок);
 * - при `needWaveform` вычисляет 64 пика PCM через `ffmpeg` с мягким fallback при `ENOENT`.
 */
@Injectable()
export class VoiceProbeService {
  private readonly tools: VideoTools;
  private activeProbes = 0;
  private readonly waitQueue: Array<() => void> = [];
  private maxConcurrent = DEFAULT_MAX_CONCURRENT_PROBES;
  private maxQueued = DEFAULT_MAX_QUEUED_PROBES;

  constructor(
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(VoiceProbeService.name);
    this.tools = defaultVideoTools();
  }

  /** Переопределение лимитов семафора для модульных тестов параллелизма. */
  setConcurrencyLimitsForTests(maxConcurrent: number, maxQueued: number): void {
    this.maxConcurrent = maxConcurrent;
    this.maxQueued = maxQueued;
  }

  /** Проверить сохранённый в хранилище аудиофайл через `ffprobe` (и при необходимости `ffmpeg`). */
  async probeStoredFile(
    fileId: string,
    optionsOrTools?: VoiceProbeOptions | VideoTools,
  ): Promise<VoiceProbeOutcome> {
    if (typeof this.storage.get !== 'function') {
      return { status: 'unavailable' };
    }
    const opts: VoiceProbeOptions =
      optionsOrTools && 'ffprobe' in optionsOrTools
        ? { tools: optionsOrTools }
        : (optionsOrTools ?? {});
    const tools = opts.tools ?? this.tools;

    const acquired = await this.acquireSlot();
    if (!acquired) {
      this.logger.warn({ fileId }, 'Превышен лимит параллельных проверок голосовых сообщений');
      return { status: 'busy' };
    }

    let dir: string | null = null;
    try {
      dir = await mkdtemp(path.join(tmpdir(), 'nodus-voice-'));
      const filePath = path.join(dir, 'input.audio');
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
          '-probesize',
          '1000000',
          '-analyzeduration',
          '2000000',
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
      const waveform = opts.needWaveform
        ? await this.extractServerWaveform(fileId, filePath, dir, tools)
        : null;
      return { status: 'ok', probe, waveform };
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
      this.releaseSlot();
      if (dir) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /** Вычисление серверной звуковой волны через `ffmpeg` (мягкий fallback при недоступности). */
  private async extractServerWaveform(
    fileId: string,
    filePath: string,
    dir: string,
    tools: VideoTools,
  ): Promise<number[] | null> {
    const pcmPath = path.join(dir, 'pcm.s16le');
    try {
      await tools.run(
        tools.ffmpeg,
        [
          '-v',
          'error',
          '-max_alloc',
          FFMPEG_MAX_ALLOC,
          '-protocol_whitelist',
          'file',
          '-i',
          filePath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          '8000',
          '-t',
          FFMPEG_MAX_SECONDS,
          '-f',
          's16le',
          '-y',
          pcmPath,
        ],
        AUDIO_PROBE_TIMEOUT_MS,
      );
      const pcm = await readFile(pcmPath);
      return computeWaveformFromPcm16(pcm, VOICE_WAVEFORM_BARS);
    } catch (error) {
      this.logger.debug(
        { fileId, err: error },
        'Серверный расчёт волны ffmpeg недоступен — оставляем fallback',
      );
      return null;
    }
  }

  /** Занять слот семафора параллельных проб; false — очередь переполнена (429). */
  private acquireSlot(): Promise<boolean> {
    if (this.activeProbes < this.maxConcurrent) {
      this.activeProbes += 1;
      return Promise.resolve(true);
    }
    if (this.waitQueue.length >= this.maxQueued) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      this.waitQueue.push(() => {
        this.activeProbes += 1;
        resolve(true);
      });
    });
  }

  /** Освободить слот семафора и разбудить следующий запрос из очереди. */
  private releaseSlot(): void {
    this.activeProbes = Math.max(0, this.activeProbes - 1);
    const next = this.waitQueue.shift();
    if (next) next();
  }
}
