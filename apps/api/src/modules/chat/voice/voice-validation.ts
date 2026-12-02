import {
  ALLOWED_VOICE_MIMES,
  MAX_VOICE_DURATION_MS,
  VOICE_DURATION_TOLERANCE_MS,
  VOICE_WAVEFORM_BARS,
} from '../messages/attachments.constants.js';

/**
 * Чистые функции валидации и нормализации голосовых сообщений (#1172):
 * проверка MIME-типа, разбор/ресемплинг пиков звуковой волны и разбор
 * вывода `ffprobe` (по образцу `video-probe.ts`).
 */

/** Результат проверки аудиопотока через `ffprobe`. */
export interface AudioProbe {
  /** Длительность в миллисекундах; null — контейнер не сообщил длину. */
  durationMs: number | null;
  /** Индекс первого настоящего аудиопотока. */
  streamIndex: number;
  /** Имя кодека из ffprobe (например `opus`, `aac`). */
  codecName: string | null;
}

/**
 * Извлекает базовый MIME-тип без параметров (`audio/webm;codecs=opus` → `audio/webm`)
 * и проверяет его по белому списку допустимых аудиоформатов голосовых.
 * Возвращает нормализованный MIME или null, если формат не разрешён.
 */
export function normalizeVoiceMime(rawMime: string): string | null {
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  return ALLOWED_VOICE_MIMES.has(base) ? base : null;
}

/**
 * Ресемплирует массив пиков громкости с сохранением максимумов (peak-preserving),
 * чтобы короткие звуки речи не терялись при сжатии, и нормирует значения к 0..100.
 */
export function resampleWaveformPeaks(
  samples: readonly number[],
  targetBars: number = VOICE_WAVEFORM_BARS,
): number[] {
  if (samples.length === 0 || targetBars <= 0) return [];
  const clamped = samples.map((value) => {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100, Math.round(value)));
  });
  if (clamped.length <= targetBars) return clamped;
  const out: number[] = [];
  for (let i = 0; i < targetBars; i += 1) {
    const start = Math.floor((i * clamped.length) / targetBars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * clamped.length) / targetBars));
    let peak = 0;
    for (let j = start; j < end && j < clamped.length; j += 1) {
      if (clamped[j]! > peak) peak = clamped[j]!;
    }
    out.push(peak);
  }
  return out;
}

/**
 * Безопасно разбирает JSON-строку `waveform` из multipart-поля загрузки.
 * Возвращает нормализованный массив до `VOICE_WAVEFORM_BARS` целых `0..100`
 * или null, если поле не передано / невалидно.
 */
export function parseWaveformField(raw: string | undefined): number[] | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 512) return null;
  const numeric: number[] = [];
  for (const item of parsed) {
    if (typeof item !== 'number' || !Number.isFinite(item)) return null;
    numeric.push(item);
  }
  return resampleWaveformPeaks(numeric, VOICE_WAVEFORM_BARS);
}

/**
 * Проверяет, что длительность голосового укладывается в потолок 10 мин + допуск.
 * Осознанный компромисс для WebM без EBML-элемента Duration (Chromium MediaRecorder,
 * Chrome bug #642012): при `durationMs === null` разрешаем загрузку, опираясь на
 * жёсткий серверный потолок размера `MAX_VOICE_BYTES = 25 МБ` и проверку аудиопотока
 * через `ffprobe`. При наличии длительности потолок 10 мин применяется строго.
 */
export function isVoiceDurationAllowed(durationMs: number | null | undefined): boolean {
  if (durationMs === null || durationMs === undefined) return true;
  if (!Number.isFinite(durationMs) || durationMs < 0) return false;
  return durationMs <= MAX_VOICE_DURATION_MS + VOICE_DURATION_TOLERANCE_MS;
}

/**
 * Вычисляет нормализованные пики звуковой волны (0..100) из сырого буфера
 * mono 16-bit signed little-endian PCM (выход `ffmpeg -ac 1 -f s16le`).
 * Используется на сервере, если клиент не прислал `waveform` или прислал битое поле (#1172).
 */
export function computeWaveformFromPcm16(
  pcmBuffer: Buffer,
  targetBars: number = VOICE_WAVEFORM_BARS,
): number[] | null {
  const sampleCount = Math.floor(pcmBuffer.byteLength / 2);
  if (sampleCount === 0 || targetBars <= 0) return null;
  const rawRms: number[] = [];
  for (let i = 0; i < targetBars; i += 1) {
    const start = Math.floor((i * sampleCount) / targetBars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * sampleCount) / targetBars));
    let sumSq = 0;
    let count = 0;
    for (let j = start; j < end && j < sampleCount; j += 1) {
      const sample = pcmBuffer.readInt16LE(j * 2) / 32_768;
      sumSq += sample * sample;
      count += 1;
    }
    rawRms.push(count > 0 ? Math.sqrt(sumSq / count) : 0);
  }
  const maxRms = Math.max(...rawRms, 0.01);
  return rawRms.map((value) => Math.max(0, Math.min(100, Math.round((value / maxRms) * 100))));
}

interface RawAudioStream {
  codec_type?: unknown;
  codec_name?: unknown;
  duration?: unknown;
}

function finitePositive(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * Разбор `ffprobe -print_format json` для голосового вложения (#1172):
 * проверяет наличие хотя бы одного аудиопотока и извлекает длительность.
 */
export function parseAudioProbe(raw: unknown): AudioProbe | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as { streams?: unknown; format?: { duration?: unknown } | null };
  if (!Array.isArray(data.streams)) return null;
  const streams = data.streams as RawAudioStream[];
  const streamIndex = streams.findIndex((stream) => stream?.codec_type === 'audio');
  if (streamIndex === -1) return null;
  const stream = streams[streamIndex]!;
  const seconds = finitePositive(data.format?.duration) ?? finitePositive(stream.duration) ?? null;
  const durationMs = seconds === null ? null : Math.round(seconds * 1000);
  const codecName =
    typeof stream.codec_name === 'string' && stream.codec_name.length > 0
      ? stream.codec_name
      : null;
  return { durationMs, streamIndex, codecName };
}
