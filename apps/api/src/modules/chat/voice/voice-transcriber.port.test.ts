import { describe, expect, it } from 'vitest';

import { DisabledVoiceTranscriber, VOICE_TRANSCRIBER } from './voice-transcriber.port.js';

/** Модульные тесты точки расширения транскрибации голосовых (I13, #1172). */

describe('DisabledVoiceTranscriber', () => {
  it('экспортирует уникальный токен инъекции и сообщает о выключенной транскрибации', async () => {
    expect(typeof VOICE_TRANSCRIBER).toBe('symbol');

    const transcriber = new DisabledVoiceTranscriber();
    expect(transcriber.isAvailable()).toBe(false);
    await expect(transcriber.transcribe()).rejects.toThrow(
      'Voice transcription provider is not configured',
    );
  });
});
