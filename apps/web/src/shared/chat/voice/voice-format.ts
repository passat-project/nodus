/**
 * Утилиты голосовых сообщений (#1172): форматирование времени, выбор кодека
 * MediaRecorder, peak-preserving ресемплинг волны, декодирование волны из Blob
 * и бесшовная склейка сегментов дозаписи в mono WAV.
 */

export const MAX_VOICE_DURATION_MS = 10 * 60 * 1000;
export const MIN_VOICE_DURATION_MS = 1000;
export const VOICE_WAVEFORM_BARS = 64;
export const VOICE_SPEEDS = [1, 1.5, 2] as const;
export type VoicePlaybackSpeed = (typeof VOICE_SPEEDS)[number];

/** Следующая скорость воспроизведения по кругу: 1× → 1.5× → 2× → 1×. */
export function nextVoiceSpeed(current: VoicePlaybackSpeed): VoicePlaybackSpeed {
  const index = VOICE_SPEEDS.indexOf(current);
  return VOICE_SPEEDS[(index + 1) % VOICE_SPEEDS.length] ?? 1;
}

/** Форматирование длительности в `M:SS` (например `0:07`, `1:24`, `10:00`). */
export function formatVoiceDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return '0:00';
  }
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Форматирование скорости для кнопки (`1×`, `1.5×`, `2×`). */
export function formatVoiceSpeed(speed: VoicePlaybackSpeed): string {
  return `${speed}×`;
}

/** Выбор наилучшего поддерживаемого кодека браузера (Opus → MP4/AAC fallback). */
export function selectVoiceMimeType(): { mime: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates: Array<{ mime: string; ext: string }> = [
    { mime: 'audio/webm;codecs=opus', ext: 'webm' },
    { mime: 'audio/webm', ext: 'webm' },
    { mime: 'audio/ogg;codecs=opus', ext: 'ogg' },
    { mime: 'audio/mp4', ext: 'm4a' },
    { mime: 'audio/ogg', ext: 'ogg' },
  ];
  for (const candidate of candidates) {
    if (
      typeof MediaRecorder.isTypeSupported === 'function' &&
      MediaRecorder.isTypeSupported(candidate.mime)
    ) {
      return candidate;
    }
  }
  return { mime: '', ext: 'webm' };
}

/**
 * Ресемплинг массива пиков с сохранением максимумов (peak-preserving),
 * чтобы короткие звуки речи не терялись при сжатии к `targetBars` столбикам.
 */
export function resampleWaveform(
  samples: readonly number[],
  targetBars: number = VOICE_WAVEFORM_BARS,
): number[] {
  if (samples.length === 0 || targetBars <= 0) return [];
  const normalized = samples.map((value) =>
    Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0,
  );
  if (normalized.length === targetBars) return normalized;
  if (normalized.length < targetBars) {
    // Растягиваем линейно-блочно, если короткая запись дала меньше сэмплов.
    return Array.from({ length: targetBars }, (_, i) => {
      const idx = Math.min(normalized.length - 1, Math.floor((i * normalized.length) / targetBars));
      return normalized[idx] ?? 0;
    });
  }
  const out: number[] = [];
  for (let i = 0; i < targetBars; i += 1) {
    const start = Math.floor((i * normalized.length) / targetBars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * normalized.length) / targetBars));
    let peak = 0;
    for (let j = start; j < end && j < normalized.length; j += 1) {
      if (normalized[j]! > peak) peak = normalized[j]!;
    }
    out.push(peak);
  }
  return out;
}

/** Заглушка мягкой волны, если у старого/внешнего аудио нет сохранённых пиков. */
export function fallbackWaveform(bars: number = 48): number[] {
  return Array.from({ length: bars }, (_, i) => {
    const wave = Math.sin((i / bars) * Math.PI * 5) * 0.35 + 0.5;
    return Math.round(18 + wave * 42);
  });
}

/**
 * Вычисление нормализованных пиков (0..100) напрямую из PCM-сэмплов AudioBuffer.
 * Нормировка по 92-му перцентилю + перцептивная степень 0.65 защищает волну от
 * сплющивания из-за одиночного щелчка микрофона в начале/конце записи (#1172).
 */
export function waveformFromPcm(
  channelData: Float32Array,
  targetBars: number = VOICE_WAVEFORM_BARS,
): number[] {
  if (channelData.length === 0 || targetBars <= 0) return fallbackWaveform(targetBars);
  const rawPeaks: number[] = [];
  const blockSize = Math.max(1, Math.floor(channelData.length / targetBars));
  for (let i = 0; i < targetBars; i += 1) {
    const start = i * blockSize;
    const end = Math.min(channelData.length, start + blockSize);
    let sumSq = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      const s = channelData[j] ?? 0;
      sumSq += s * s;
      count += 1;
    }
    rawPeaks.push(count > 0 ? Math.sqrt(sumSq / count) : 0);
  }
  const sorted = [...rawPeaks].sort((a, b) => a - b);
  const p92 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.92))] ?? 0;
  const maxVal = sorted[sorted.length - 1] ?? 0;
  const ref = Math.max(p92 > 0.005 ? p92 : maxVal, 0.01);
  return rawPeaks.map((rms) => {
    const norm = Math.min(1, rms / ref);
    const shaped = Math.pow(norm, 0.65);
    return Math.max(8, Math.min(100, Math.round(shaped * 100)));
  });
}

/**
 * Декодирует аудиофайл через Web Audio API для вычисления честной звуковой
 * волны (не зависит от FPS или свёрнутой вкладки при записи). При недоступности
 * AudioContext возвращает ресемплированные живые пики.
 */
export async function extractWaveformFromBlob(
  blob: Blob,
  liveLevels: readonly number[],
  bars: number = VOICE_WAVEFORM_BARS,
): Promise<{ waveform: number[]; decodedDurationMs: number | null }> {
  const Ctor =
    typeof window !== 'undefined'
      ? (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;
  if (!Ctor) {
    return {
      waveform: liveLevels.length > 0 ? resampleWaveform(liveLevels, bars) : fallbackWaveform(bars),
      decodedDurationMs: null,
    };
  }
  const ctx = new Ctor();
  try {
    const buffer = await blob.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(buffer.slice(0));
    const channel = audioBuffer.getChannelData(0);
    return {
      waveform: waveformFromPcm(channel, bars),
      decodedDurationMs: Number.isFinite(audioBuffer.duration)
        ? Math.round(audioBuffer.duration * 1000)
        : null,
    };
  } catch {
    return {
      waveform: liveLevels.length > 0 ? resampleWaveform(liveLevels, bars) : fallbackWaveform(bars),
      decodedDurationMs: null,
    };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

/** Кодирование mono Float32 PCM в стандартный 16-bit PCM WAV (seekable везде). */
export function encodeMonoWav(samples: Float32Array, sampleRate: number): Blob {
  const bytesPerSample = 2;
  const dataLength = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true); // 16 bit
  writeStr(36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Склейка нескольких сегментов (после «Пауза → Продолжить запись») в один
 * бесшовный mono 16 kHz WAV с вычислением точной волны и длительности.
 */
export async function mergeAudioSegments(
  segments: readonly Blob[],
  liveLevels: readonly number[],
): Promise<{
  blob: Blob;
  mime: string;
  ext: string;
  durationMs: number | null;
  waveform: number[];
}> {
  if (segments.length === 1) {
    const single = segments[0]!;
    const mime = single.type || 'audio/webm';
    const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
    const { waveform, decodedDurationMs } = await extractWaveformFromBlob(single, liveLevels);
    return { blob: single, mime, ext, durationMs: decodedDurationMs, waveform };
  }
  const Ctor =
    typeof window !== 'undefined'
      ? (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;
  if (!Ctor) {
    const fallback = new Blob([...segments], { type: segments[0]?.type || 'audio/webm' });
    return {
      blob: fallback,
      mime: fallback.type,
      ext: 'webm',
      durationMs: null,
      waveform: resampleWaveform(liveLevels),
    };
  }
  // Речевой моно 16 kHz: 32 КБ/с (~1.9 МБ/мин), укладывается в лимит 25 МБ для 10 мин.
  const targetRate = 16_000;
  const ctx = new Ctor();
  try {
    const decoded: AudioBuffer[] = [];
    for (const seg of segments) {
      const buf = await seg.arrayBuffer();
      decoded.push(await ctx.decodeAudioData(buf.slice(0)));
    }
    const totalDuration = decoded.reduce((acc, item) => acc + item.duration, 0);
    const totalFrames = Math.max(1, Math.ceil(totalDuration * targetRate));
    const offline = new OfflineAudioContext(1, totalFrames, targetRate);
    let cursor = 0;
    for (const item of decoded) {
      const source = offline.createBufferSource();
      source.buffer = item;
      source.connect(offline.destination);
      source.start(cursor);
      cursor += item.duration;
    }
    const rendered = await offline.startRendering();
    const pcm = rendered.getChannelData(0);
    const wav = encodeMonoWav(pcm, targetRate);
    return {
      blob: wav,
      mime: 'audio/wav',
      ext: 'wav',
      durationMs: Math.round(rendered.duration * 1000),
      waveform: waveformFromPcm(pcm),
    };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
