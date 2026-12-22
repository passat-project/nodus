import { Inject, Injectable } from '@nestjs/common';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PinoLogger } from 'nestjs-pino';

import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { VOICE_WAVEFORM_BARS } from '../messages/attachments.constants.js';
import {
  defaultVideoTools,
  isToolBinaryNotFoundError,
  type VideoTools,
} from '../messages/video-thumbnail.js';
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

/** Белый список допустимых аудио-демуксеров для `ffprobe`/`ffmpeg` (#1711). */
export const VOICE_FORMAT_WHITELIST = 'ogg,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,aac';
const ALLOWED_VOICE_FORMAT_TOKENS = new Set(VOICE_FORMAT_WHITELIST.split(','));

/**
 * Проверяет magic bytes начала файла (первые 16 байт) на принадлежность к
 * поддерживаемому аудиоконтейнеру (OGG, WebM/Matroska, MP4/M4A, WAV, MP3, AAC ADTS, #1711).
 */
export function hasValidVoiceMagicBytes(header: Buffer): boolean {
  if (header.length < 4) return false;
  // OGG (`OggS`)
  if (header[0] === 0x4f && header[1] === 0x67 && header[2] === 0x67 && header[3] === 0x53) {
    return true;
  }
  // WebM / Matroska EBML (`1A 45 DF A3`)
  if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
    return true;
  }
  // WAV (`RIFF....WAVE`)
  if (
    header.length >= 12 &&
    header[0] === 0x52 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x46 &&
    header[8] === 0x57 &&
    header[9] === 0x41 &&
    header[10] === 0x56 &&
    header[11] === 0x45
  ) {
    return true;
  }
  // ISO BMFF / MP4 / M4A (`....ftyp`)
  if (
    header.length >= 8 &&
    header[4] === 0x66 &&
    header[5] === 0x74 &&
    header[6] === 0x79 &&
    header[7] === 0x70
  ) {
    return true;
  }
  // MP3 (`ID3`)
  if (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
    return true;
  }
  // MP3 / AAC ADTS frame sync (`11111111 111xxxxx`)
  if (header[0] === 0xff && (header[1]! & 0xe0) === 0xe0) {
    return true;
  }
  return false;
}

/** Проверяет, что `format.format_name` из `ffprobe` входит в белый список аудио-демуксеров. */
function isAllowedProbeFormat(json: unknown): boolean {
  if (!json || typeof json !== 'object') return false;
  const format = (json as { format?: { format_name?: unknown } }).format;
  if (!format || typeof format.format_name !== 'string') return false;
  const names = format.format_name
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return names.length > 0 && names.some((name) => ALLOWED_VOICE_FORMAT_TOKENS.has(name));
}

/** Читает первые 16 байт файла для проверки magic bytes до запуска `ffprobe`. */
async function readMagicHeader(filePath: string): Promise<Buffer> {
  const handle = await open(filePath, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buf, 0, 16, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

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
      // Отсутствие сохранённого файла — не `unavailable`, а ошибка проверки (fail-closed, #1711).
      if (!content) return { status: 'invalid', reason: 'no_audio_stream' };
      await pipeline(content.stream, createWriteStream(filePath));
      const header = await readMagicHeader(filePath);
      if (!hasValidVoiceMagicBytes(header)) {
        this.logger.warn({ fileId }, 'Загруженный голосовой файл не прошёл проверку magic bytes');
        return { status: 'invalid', reason: 'no_audio_stream' };
      }
      const { stdout } = await tools.run(
        tools.ffprobe,
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-format_whitelist',
          VOICE_FORMAT_WHITELIST,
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
      if (!isAllowedProbeFormat(json)) {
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
      // Отличаем строго `ENOENT` самого `spawn` бинаря от подстроки `ENOENT` в stderr `ffprobe` (#1711).
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (isToolBinaryNotFoundError(error) || code === 'ENOENT') {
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
          '-format_whitelist',
          VOICE_FORMAT_WHITELIST,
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
