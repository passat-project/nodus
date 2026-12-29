import { StreamableFile } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CustomSoundService } from './custom-sound.service.js';
import { NotificationsController } from './notifications.controller.js';

const ALLOWED_USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';

/** Минимальный валидный MP3-буфер с ID3-заголовком для тестов. */
const VALID_MP3_BASE64 = Buffer.from([
  0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x00,
]).toString('base64');

/** Минимальный валидный WAV-буфер (`RIFF....WAVE`) для тестов. */
const VALID_WAV_BASE64 = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1').toString('base64');

const ENV_KEYS = [
  'NOTIFY_CUSTOM_SOUND_USER_IDS',
  'NOTIFY_CUSTOM_SOUND_SCOPE',
  'NOTIFY_CUSTOM_SOUND_VOLUME',
  'NOTIFY_CUSTOM_SOUND_UNTIL',
  'NOTIFY_CUSTOM_SOUND_BASE64',
] as const;

describe('CustomSoundService (#2017)', () => {
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it('возвращает null для всех, когда env-переменные не заданы', () => {
    const service = new CustomSoundService();
    expect(service.getConfigForUser(ALLOWED_USER)).toBeNull();
    expect(service.getAudioForUser(ALLOWED_USER)).toBeNull();
  });

  it('отдаёт метаданные и бинарный MP3 строго пользователям из allowlist и null остальным', () => {
    process.env.NOTIFY_CUSTOM_SOUND_USER_IDS = ` ${ALLOWED_USER.toUpperCase()} , not-a-uuid `;
    process.env.NOTIFY_CUSTOM_SOUND_SCOPE = 'urgent';
    process.env.NOTIFY_CUSTOM_SOUND_VOLUME = '0.9';
    process.env.NOTIFY_CUSTOM_SOUND_BASE64 = VALID_MP3_BASE64;

    const service = new CustomSoundService();
    const cfg = service.getConfigForUser(ALLOWED_USER);
    expect(cfg).toEqual({
      scope: 'urgent',
      volume: 0.9,
      version: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    const audio = service.getAudioForUser(ALLOWED_USER);
    expect(audio?.mime).toBe('audio/mpeg');
    expect(audio?.buffer.byteLength).toBeGreaterThan(0);

    // Чужой пользователь никогда не получает ни конфиг, ни аудио.
    expect(service.getConfigForUser(OTHER_USER)).toBeNull();
    expect(service.getAudioForUser(OTHER_USER)).toBeNull();
  });

  it('поддерживает WAV, scope=all и авто-выключение по NOTIFY_CUSTOM_SOUND_UNTIL', () => {
    process.env.NOTIFY_CUSTOM_SOUND_USER_IDS = ALLOWED_USER;
    process.env.NOTIFY_CUSTOM_SOUND_SCOPE = 'all';
    process.env.NOTIFY_CUSTOM_SOUND_UNTIL = '2027-01-01T00:00:00+03:00';
    process.env.NOTIFY_CUSTOM_SOUND_BASE64 = VALID_WAV_BASE64;

    const service = new CustomSoundService();
    const before = new Date('2026-12-31T20:00:00Z'); // 23:00 по Минску
    const after = new Date('2026-12-31T21:00:01Z'); // 00:00:01 1 января по Минску

    expect(service.getConfigForUser(ALLOWED_USER, before)?.scope).toBe('all');
    expect(service.getAudioForUser(ALLOWED_USER, before)?.mime).toBe('audio/wav');

    expect(service.getConfigForUser(ALLOWED_USER, after)).toBeNull();
    expect(service.getAudioForUser(ALLOWED_USER, after)).toBeNull();
  });

  it('работает fail-closed при битой дате, чужих magic bytes или превышении 256 КБ', () => {
    process.env.NOTIFY_CUSTOM_SOUND_USER_IDS = ALLOWED_USER;
    process.env.NOTIFY_CUSTOM_SOUND_BASE64 = VALID_MP3_BASE64;
    process.env.NOTIFY_CUSTOM_SOUND_UNTIL = 'invalid-date';
    const service = new CustomSoundService();
    expect(service.getConfigForUser(ALLOWED_USER)).toBeNull();

    // Не-аудио содержимое (HTML/текст).
    delete process.env.NOTIFY_CUSTOM_SOUND_UNTIL;
    process.env.NOTIFY_CUSTOM_SOUND_BASE64 = Buffer.from('<script>alert(1)</script>').toString(
      'base64',
    );
    expect(service.getConfigForUser(ALLOWED_USER)).toBeNull();

    // Превышение лимита 256 КБ.
    const huge = Buffer.alloc(270_000);
    huge.set([0x49, 0x44, 0x33], 0);
    process.env.NOTIFY_CUSTOM_SOUND_BASE64 = huge.toString('base64');
    expect(service.getConfigForUser(ALLOWED_USER)).toBeNull();
  });

  it('NotificationsController.customSound отдаёт StreamableFile с заголовками для allowlist и 404 остальным', () => {
    process.env.NOTIFY_CUSTOM_SOUND_USER_IDS = ALLOWED_USER;
    process.env.NOTIFY_CUSTOM_SOUND_BASE64 = VALID_MP3_BASE64;
    const customSound = new CustomSoundService();
    const controller = new NotificationsController({} as never, customSound);
    const headers: Record<string, string> = {};
    const reply = {
      header: vi.fn((k: string, v: string) => {
        headers[k] = v;
        return reply;
      }),
    };

    const file = controller.customSound({ id: ALLOWED_USER } as never, reply as never);
    expect(file).toBeInstanceOf(StreamableFile);
    expect(headers['Content-Type']).toBe('audio/mpeg');
    expect(headers['Cache-Control']).toBe('private, no-store');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');

    expect(() => controller.customSound({ id: OTHER_USER } as never, reply as never)).toThrow(
      'Custom notification sound not found',
    );
  });
});
