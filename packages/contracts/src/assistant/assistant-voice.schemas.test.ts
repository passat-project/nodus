import { describe, expect, it } from 'vitest';

import {
  ASSISTANT_VOICE_LIMITS,
  isAssistantVoiceMimeSupported,
  normalizeAudioMime,
} from './assistant-voice.schemas.js';

/** Тесты общих MIME-помощников голосового ввода ассистента (#1300). */

describe('assistant voice MIME (#1300)', () => {
  it('нормализует codecs-параметры и пустые значения', () => {
    expect(normalizeAudioMime('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(normalizeAudioMime(' Audio/MP4; codecs=mp4a.40.2 ')).toBe('audio/mp4');
    expect(normalizeAudioMime(null)).toBe('');
    expect(normalizeAudioMime(undefined)).toBe('');
  });

  it('проверяет базовый MIME по белому списку', () => {
    expect(isAssistantVoiceMimeSupported('audio/webm;codecs=opus')).toBe(true);
    expect(isAssistantVoiceMimeSupported('audio/mp4')).toBe(true);
    expect(isAssistantVoiceMimeSupported('audio/flac')).toBe(false);
    expect(isAssistantVoiceMimeSupported('')).toBe(false);
  });

  it('держит байтовый и временной лимиты согласованными с 5 минутами', () => {
    expect(ASSISTANT_VOICE_LIMITS.maxDurationMs).toBe(5 * 60 * 1000);
    // 5 минут WAV 16 кГц моно (16 бит) ≈ 9,6 МБ; потолок даёт запас, но не 25 МБ.
    expect(ASSISTANT_VOICE_LIMITS.maxBytes).toBeLessThan(15 * 1024 * 1024);
  });
});
