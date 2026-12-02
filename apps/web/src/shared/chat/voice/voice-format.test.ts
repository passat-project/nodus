// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  encodeMonoWav,
  extractWaveformFromBlob,
  fallbackWaveform,
  formatVoiceDuration,
  formatVoiceSpeed,
  mergeAudioSegments,
  nextVoiceSpeed,
  resampleWaveform,
  waveformFromPcm,
} from './voice-format.js';

describe('voice-format (#1172)', () => {
  it('форматирует длительность в M:SS и скорость воспроизведения', () => {
    expect(formatVoiceDuration(0)).toBe('0:00');
    expect(formatVoiceDuration(null)).toBe('0:00');
    expect(formatVoiceDuration(7_400)).toBe('0:07');
    expect(formatVoiceDuration(84_900)).toBe('1:24');
    expect(formatVoiceDuration(600_000)).toBe('10:00');
    expect(formatVoiceSpeed(1)).toBe('1×');
    expect(formatVoiceSpeed(1.5)).toBe('1.5×');
    expect(formatVoiceSpeed(2)).toBe('2×');
  });

  it('переключает скорость строго по кругу 1 → 1.5 → 2 → 1', () => {
    expect(nextVoiceSpeed(1)).toBe(1.5);
    expect(nextVoiceSpeed(1.5)).toBe(2);
    expect(nextVoiceSpeed(2)).toBe(1);
  });

  it('ресемплирует волну с сохранением пиков и нормализацией в 0..100', () => {
    const samples = Array.from({ length: 120 }, (_, i) => (i === 5 ? 92 : 10));
    const bars = resampleWaveform(samples, 40);
    expect(bars).toHaveLength(40);
    expect(Math.max(...bars)).toBe(92);

    // Короткий массив растягивается до нужного числа столбиков.
    expect(resampleWaveform([20, 80], 4)).toEqual([20, 20, 80, 80]);
    expect(fallbackWaveform(32)).toHaveLength(32);
  });

  it('строит волну из PCM и кодирует валидный RIFF/WAVE заголовок', async () => {
    const pcm = new Float32Array(1600);
    for (let i = 0; i < pcm.length; i += 1) {
      pcm[i] = i < 800 ? Math.sin(i * 0.2) * 0.5 : 0.01;
    }
    const wave = waveformFromPcm(pcm, 16);
    expect(wave).toHaveLength(16);
    // Первая половина громче второй.
    expect(wave[2]!).toBeGreaterThan(wave[14]!);

    const wav = encodeMonoWav(pcm, 16_000);
    expect(wav.type).toBe('audio/wav');
    expect(wav.size).toBe(44 + pcm.length * 2);
    const bytes = new Uint8Array(await wav.arrayBuffer());
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('extractWaveformFromBlob и mergeAudioSegments декодируют одиночный и составной WAV', async () => {
    const pcm = new Float32Array(320).fill(0.4);
    const fakeBuffer = {
      duration: 1.5,
      getChannelData: () => pcm,
    };
    const decodeAudioData = vi.fn(async () => fakeBuffer);
    const close = vi.fn(async () => undefined);
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function AudioContextMock() {
        return { decodeAudioData, close };
      }),
    );
    vi.stubGlobal(
      'OfflineAudioContext',
      vi.fn(function OfflineMock() {
        return {
          destination: {},
          createBufferSource: () => ({ buffer: null, connect: vi.fn(), start: vi.fn() }),
          startRendering: vi.fn(async () => ({ duration: 3, getChannelData: () => pcm })),
        };
      }),
    );

    const blob1 = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' });
    const blob2 = new Blob([new Uint8Array([4, 5, 6])], { type: 'audio/webm' });

    const single = await mergeAudioSegments([blob1], [10, 50]);
    expect(single.ext).toBe('webm');
    expect(single.durationMs).toBe(1500);

    const merged = await mergeAudioSegments([blob1, blob2], [10, 50]);
    expect(merged.mime).toBe('audio/wav');
    expect(merged.ext).toBe('wav');
    expect(merged.durationMs).toBe(3000);
    expect(merged.waveform.length).toBeGreaterThan(0);

    // Ошибка decodeAudioData падает в fallback по живым уровням без исключения.
    decodeAudioData.mockRejectedValueOnce(new Error('bad codec'));
    const fallback = await extractWaveformFromBlob(blob1, [20, 80], 4);
    expect(fallback.decodedDurationMs).toBeNull();
    expect(fallback.waveform).toEqual([20, 20, 80, 80]);
  });
});
