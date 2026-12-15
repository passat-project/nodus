import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

const PROBE_TIMEOUT_MS = 10_000;
const PROBE_MAX_BUFFER = 256 * 1024;

export type AudioDurationProbeResult =
  | { status: 'ok'; durationMs: number }
  /** Контейнер читаем и аудиопоток есть, но длительность не записана (WebM
   *  Chromium MediaRecorder без EBML Duration, bug #642012) — вызывающий
   *  опирается на жёсткий лимит размера, как в чате (#1172). */
  | { status: 'duration_unknown' }
  /** Бинаря нет (dev-хост) — мягкий fallback, как в чате (#1172). */
  | { status: 'unavailable' }
  /** ffprobe запустился, но контейнер нечитаем/без аудиопотока — fail-closed. */
  | { status: 'invalid' };

interface FfprobeStream {
  codec_type?: string;
  duration?: string | number;
}

interface FfprobeJson {
  format?: { duration?: string | number } | null;
  streams?: FfprobeStream[];
}

function finitePositiveSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/** Запуск ffprobe с колбэком (простая обёртка — тестируется подменой execFile). */
function runFfprobe(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      process.env.FFPROBE_PATH?.trim() || 'ffprobe',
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
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: PROBE_MAX_BUFFER },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

/**
 * Авторитетная длительность голосового запроса ассистента (#1300) через
 * `ffprobe`: клиентский `durationMs` — только UX-подсказка, лимит 5 минут
 * проверяется по контейнеру. `-protocol_whitelist file` закрывает SSRF через
 * DASH/HLS/concat-манифесты; нечитаемый контейнер или отсутствие аудиопотока —
 * `invalid` (fail-closed). `unavailable` — только отсутствие бинаря на dev.
 */
@Injectable()
export class AudioDurationProbe {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(AudioDurationProbe.name);
  }

  async probeMs(audio: Buffer, filename: string): Promise<AudioDurationProbeResult> {
    let dir: string | null = null;
    try {
      dir = await mkdtemp(path.join(tmpdir(), 'nodus-assistant-voice-'));
      const filePath = path.join(dir, filename);
      await writeFile(filePath, audio, { mode: 0o600 });
      const stdout = await runFfprobe(filePath);
      let data: FfprobeJson;
      try {
        data = JSON.parse(stdout) as FfprobeJson;
      } catch {
        return { status: 'invalid' };
      }
      const audioStream = Array.isArray(data.streams)
        ? data.streams.find((stream) => stream.codec_type === 'audio')
        : undefined;
      if (!audioStream) return { status: 'invalid' };
      const seconds =
        finitePositiveSeconds(data.format?.duration) ?? finitePositiveSeconds(audioStream.duration);
      return seconds === null
        ? { status: 'duration_unknown' }
        : { status: 'ok', durationMs: Math.round(seconds * 1000) };
    } catch (error) {
      const code = (error as { code?: string | number }).code;
      if (code === 'ENOENT') {
        this.logger.warn({ code }, 'assistant voice duration probe unavailable (no ffprobe)');
        return { status: 'unavailable' };
      }
      // Не логируем stderr/командную строку ffprobe (там temp-путь и шум).
      this.logger.warn(
        { code: code ?? null, reason: error instanceof Error ? error.name : 'unknown' },
        'assistant voice duration probe failed',
      );
      return { status: 'invalid' };
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
