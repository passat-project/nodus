import { describe, expect, it } from 'vitest';

import {
  isVoiceDurationAllowed,
  normalizeVoiceMime,
  parseAudioProbe,
  parseWaveformField,
  resampleWaveformPeaks,
} from './voice-validation.js';
import {
  MAX_VOICE_DURATION_MS,
  VOICE_DURATION_TOLERANCE_MS,
} from '../messages/attachments.constants.js';

describe('voice-validation (#1172)', () => {
  describe('normalizeVoiceMime', () => {
    it('нормализует разрешённые аудиоформаты и отрезает параметры кодека', () => {
      expect(normalizeVoiceMime('audio/webm;codecs=opus')).toBe('audio/webm');
      expect(normalizeVoiceMime('AUDIO/OGG; codecs=opus')).toBe('audio/ogg');
      expect(normalizeVoiceMime('audio/mp4')).toBe('audio/mp4');
      expect(normalizeVoiceMime('audio/mpeg')).toBe('audio/mpeg');
    });

    it('отклоняет неразрешённые и активные форматы', () => {
      expect(normalizeVoiceMime('image/svg+xml')).toBeNull();
      expect(normalizeVoiceMime('text/html')).toBeNull();
      expect(normalizeVoiceMime('video/webm')).toBeNull();
      expect(normalizeVoiceMime('')).toBeNull();
    });
  });

  describe('resampleWaveformPeaks и parseWaveformField', () => {
    it('сохраняет короткие пики при сжатии (peak-preserving) и клампит значения в 0..100', () => {
      const samples = Array.from({ length: 128 }, (_, i) => (i === 10 ? 95 : 5));
      const resampled = resampleWaveformPeaks(samples, 64);
      expect(resampled).toHaveLength(64);
      expect(Math.max(...resampled)).toBe(95);

      expect(resampleWaveformPeaks([-10, 50.6, 140, Number.NaN], 4)).toEqual([0, 51, 100, 0]);
    });

    it('разбирает корректный JSON и отклоняет мусор или слишком длинный массив', () => {
      expect(parseWaveformField('[10, 45, 100]')).toEqual([10, 45, 100]);
      expect(parseWaveformField('[]')).toBeNull();
      expect(parseWaveformField('not-json')).toBeNull();
      expect(parseWaveformField('["a", 10]')).toBeNull();
      expect(parseWaveformField(JSON.stringify(Array(600).fill(50)))).toBeNull();
      expect(parseWaveformField(undefined)).toBeNull();
    });
  });

  describe('isVoiceDurationAllowed', () => {
    it('пропускает длительность до 10 минут + допуск и отклоняет превышение', () => {
      expect(isVoiceDurationAllowed(0)).toBe(true);
      expect(isVoiceDurationAllowed(MAX_VOICE_DURATION_MS)).toBe(true);
      expect(isVoiceDurationAllowed(MAX_VOICE_DURATION_MS + VOICE_DURATION_TOLERANCE_MS)).toBe(
        true,
      );
      expect(isVoiceDurationAllowed(MAX_VOICE_DURATION_MS + VOICE_DURATION_TOLERANCE_MS + 1)).toBe(
        false,
      );
      expect(isVoiceDurationAllowed(-1)).toBe(false);
    });
  });

  describe('parseAudioProbe', () => {
    it('извлекает первый аудиопоток и длительность из вывода ffprobe', () => {
      const probe = parseAudioProbe({
        streams: [{ codec_type: 'audio', codec_name: 'opus', duration: '12.34' }],
        format: { duration: '12.50' },
      });
      expect(probe).toEqual({ durationMs: 12_500, streamIndex: 0, codecName: 'opus' });
    });

    it('возвращает null, если аудиопотока нет', () => {
      expect(parseAudioProbe({ streams: [{ codec_type: 'video' }] })).toBeNull();
      expect(parseAudioProbe(null)).toBeNull();
    });
  });
});
