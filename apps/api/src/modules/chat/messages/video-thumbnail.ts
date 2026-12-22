import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { parseVideoProbe, type VideoProbe } from './video-probe.js';

/** Максимальная сторона постера (WebP): ленты/галереи ≤800, как у фото. */
export const VIDEO_POSTER_MAX_EDGE = 800;

/** Потолки декодирования (security-ревью #250): крафтовый контейнер может
 *  объявить 100000×100000 — кадр такого размера убивает контейнер api по
 *  памяти. 8K (33 МП) проходит с запасом, выше — постера не будет. */
export const VIDEO_MAX_EDGE = 16_384;
export const VIDEO_MAX_PIXELS = 40_000_000;

/** Потолок одной аллокации ffmpeg (256 МиБ): фильтры/декодер не съедят RAM. */
const FFMPEG_MAX_ALLOC = '268435456';

const PROBE_TIMEOUT_MS = 10_000;
const POSTER_TIMEOUT_MS = 30_000;
/** Постер — 10% длительности, но не позже 30 с: почти все ролики открываются
 *  затемнением/заставкой, кадр 0 всегда чёрный (#250, research 07.10). */
const POSTER_POSITION_RATIO = 0.1;
const POSTER_POSITION_MAX_SECONDS = 30;
const STDOUT_CAP_BYTES = 4 * 1024 * 1024;
const STDERR_KEEP_CHARS = 2_000;

export interface VideoPosterResult extends VideoProbe {
  poster: Buffer;
}

/** Запуск внешнего бинаря (инъекция для unit-тестов: ffmpeg в CI unit-джобе
 *  не обязан стоять; интеграционный тест гоняет настоящий). */
export type ToolRun = (
  bin: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string }>;

export interface VideoTools {
  ffmpeg: string;
  ffprobe: string;
  run: ToolRun;
}

/** Пути бинарей: env-переопределение — для хост-контура, где ffmpeg не в PATH. */
export function resolveVideoBinaries(env: NodeJS.ProcessEnv = process.env): {
  ffmpeg: string;
  ffprobe: string;
} {
  return {
    ffmpeg: env.FFMPEG_PATH?.trim() || 'ffmpeg',
    ffprobe: env.FFPROBE_PATH?.trim() || 'ffprobe',
  };
}

/** Боевой набор: бинари из env и реальный spawn. */
export function defaultVideoTools(): VideoTools {
  return { ...resolveVideoBinaries(), run: runTool };
}

/** Запуск внешнего бинаря без shell: аргументы — массив (никаких инъекций),
 *  потолок времени + добивка SIGKILL (ffmpeg умеет висеть на stalled-read). */
export function runTool(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error?: Error, result?: { stdout: string; stderr: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result ?? { stdout, stderr });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error(`${path.basename(bin)}: timeout ${timeoutMs} мс`));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > STDOUT_CAP_BYTES) {
        child.kill('SIGKILL');
        finish(new Error(`${path.basename(bin)}: слишком большой вывод`));
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-STDERR_KEEP_CHARS);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') finish(new ToolBinaryNotFoundError(bin, error));
      else finish(error);
    });
    child.on('close', (code) => {
      if (code === 0) finish(undefined, { stdout, stderr });
      else finish(new Error(`${path.basename(bin)}: код ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/** Позиция кадра для постера (сек): ~10% длительности, не позже 30 с. */
export function posterPositionSeconds(durationMs: number | null): number {
  const seconds = (durationMs ?? 5_000) / 1000;
  return Math.min(Math.max(seconds * POSTER_POSITION_RATIO, 0.1), POSTER_POSITION_MAX_SECONDS);
}

/** Белый список допустимых демуксеров видео для `ffprobe`/`ffmpeg` (#1711). */
export const VIDEO_FORMAT_WHITELIST = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,flv,ogg';

/** Явная ошибка отсутствия бинаря (`spawn ENOENT`), отличимая от stderr самого процесса (#1711). */
export class ToolBinaryNotFoundError extends Error {
  readonly code = 'ENOENT';
  readonly isBinaryNotFound = true;
  constructor(bin: string, cause?: unknown) {
    super(`spawn ${path.basename(bin)} ENOENT`, { cause });
    this.name = 'ToolBinaryNotFoundError';
  }
}

/** Проверяет, вызвана ли ошибка именно отсутствием бинаря при `spawn` (а не stderr утилиты). */
export function isToolBinaryNotFoundError(error: unknown): boolean {
  if (error instanceof ToolBinaryNotFoundError) return true;
  if (
    error &&
    typeof error === 'object' &&
    'isBinaryNotFound' in error &&
    (error as { isBinaryNotFound?: unknown }).isBinaryNotFound === true
  ) {
    return true;
  }
  return false;
}

/**
 * Постер видео (#250): стрим из хранилища → временный файл (ffmpeg требует
 * seekable вход) → ffprobe (габариты с поворотом, длительность) → кадр
 * `thumbnail=n=40` (репрезентативный, а не чёрный первый) → WebP ≤800.
 *
 * Возвращает null, если файл не видео/не читается (постер опционален —
 * плитка живёт на клиентских метаданных и заглушке). Броски ffmpeg/IO —
 * наружу, вызывающий логирует и оставляет thumbFileId=null.
 */
export async function buildVideoPoster(
  stream: Readable,
  tools: VideoTools = defaultVideoTools(),
): Promise<VideoPosterResult | null> {
  const dir = await mkdtemp(path.join(tmpdir(), 'nodus-video-'));
  const input = path.join(dir, 'input.bin');
  const output = path.join(dir, 'poster.webp');
  try {
    await pipeline(stream, createWriteStream(input));

    const probed = await tools.run(
      tools.ffprobe,
      [
        '-v',
        'error',
        // `-i` — это URL, а не путь: без whitelist демуксер (DASH/HLS)
        // сходит по адресу из пользовательского файла (SSRF, security #250).
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        VIDEO_FORMAT_WHITELIST,
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        input,
      ],
      PROBE_TIMEOUT_MS,
    );
    let raw: unknown;
    try {
      raw = JSON.parse(probed.stdout);
    } catch {
      return null;
    }
    const meta = parseVideoProbe(raw);
    if (!meta) return null;
    // Бомба разрешения: проверяем ПИКОВЫЕ габариты по всем видеопотокам —
    // ffmpeg без -map декодировал бы самый крупный, а не проверенный первый.
    if (meta.maxEdge > VIDEO_MAX_EDGE || meta.maxPixels > VIDEO_MAX_PIXELS) {
      return null;
    }

    const at = posterPositionSeconds(meta.durationMs);
    await tools.run(
      tools.ffmpeg,
      [
        '-v',
        'error',
        // Тот же whitelist, что у ffprobe: только локальный файл.
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        VIDEO_FORMAT_WHITELIST,
        '-max_alloc',
        FFMPEG_MAX_ALLOC,
        '-threads',
        '1',
        '-ss',
        String(at),
        '-i',
        input,
        // Декодируем ИМЕННО проверенный поток (автовыбор взял бы самый
        // крупный и обошёл потолки габаритов — security #250).
        '-map',
        `0:${meta.streamIndex}`,
        '-frames:v',
        '1',
        '-an',
        '-vf',
        `thumbnail=n=40,scale=w=${VIDEO_POSTER_MAX_EDGE}:h=-2:force_original_aspect_ratio=decrease`,
        '-f',
        'webp',
        '-y',
        output,
      ],
      POSTER_TIMEOUT_MS,
    );
    const poster = await readFile(output);
    if (poster.byteLength === 0) return null;
    return { ...meta, poster };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
