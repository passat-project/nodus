import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PinoLogger } from 'nestjs-pino';

const { execFileMock } = vi.hoisted(() => ({ execFileMock: vi.fn() }));

vi.mock('node:child_process', () => ({ execFile: execFileMock }));

import { AudioDurationProbe } from './audio-duration-probe.js';

/** Тесты авторитетной длительности через ffprobe (#1300). */

function makeProbe(): AudioDurationProbe {
  const logger = {
    setContext: vi.fn(),
    warn: vi.fn(),
  } as unknown as PinoLogger;
  return new AudioDurationProbe(logger);
}

function callbackSuccess(stdout: string): void {
  execFileMock.mockImplementation(
    (
      _file: string,
      _args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      callback(null, stdout, '');
      return {} as never;
    },
  );
}

function callbackError(error: Error): void {
  execFileMock.mockImplementation(
    (
      _file: string,
      _args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      callback(error, '', '');
      return {} as never;
    },
  );
}

const audioJson = JSON.stringify({
  format: { duration: '123.5' },
  streams: [{ codec_type: 'audio' }],
});

describe('AudioDurationProbe (#1300)', () => {
  beforeEach(() => {
    execFileMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('возвращает длительность аудиоконтейнера с безопасным ffprobe', async () => {
    callbackSuccess(audioJson);
    const probe = makeProbe();
    await expect(probe.probeMs(Buffer.from('audio'), 'voice.webm')).resolves.toEqual({
      status: 'ok',
      durationMs: 123_500,
    });
    expect(execFileMock).toHaveBeenCalledWith(
      process.env.FFPROBE_PATH?.trim() || 'ffprobe',
      expect.arrayContaining(['-protocol_whitelist', 'file', '-show_format', '-show_streams']),
      expect.objectContaining({ timeout: 10_000 }),
      expect.any(Function),
    );
  });

  it('отдаёт unavailable только при отсутствии бинаря ffprobe (dev-fallback)', async () => {
    callbackError(Object.assign(new Error('spawn ffprobe ENOENT'), { code: 'ENOENT' }));
    await expect(makeProbe().probeMs(Buffer.from('audio'), 'voice.webm')).resolves.toEqual({
      status: 'unavailable',
    });
  });

  it('отдаёт invalid на нечитаемом контейнере — fail-closed', async () => {
    callbackError(Object.assign(new Error('ffprobe exited with 1'), { code: 1 }));
    await expect(makeProbe().probeMs(Buffer.from('audio'), 'voice.webm')).resolves.toEqual({
      status: 'invalid',
    });
  });

  it('отдаёт invalid на контейнере без аудиопотока', async () => {
    callbackSuccess(
      JSON.stringify({ format: { duration: '10' }, streams: [{ codec_type: 'video' }] }),
    );
    await expect(makeProbe().probeMs(Buffer.from('audio'), 'voice.webm')).resolves.toEqual({
      status: 'invalid',
    });
  });

  it('WebM без Duration, но с аудиопотоком — duration_unknown, не invalid', async () => {
    callbackSuccess(JSON.stringify({ format: {}, streams: [{ codec_type: 'audio' }] }));
    await expect(makeProbe().probeMs(Buffer.from('audio'), 'voice.webm')).resolves.toEqual({
      status: 'duration_unknown',
    });
  });

  it('берёт длительность из аудиопотока, если format.duration отсутствует или N/A', async () => {
    callbackSuccess(
      JSON.stringify({
        format: { duration: 'N/A' },
        streams: [{ codec_type: 'audio', duration: '12.5' }],
      }),
    );
    await expect(makeProbe().probeMs(Buffer.from('audio'), 'voice.webm')).resolves.toEqual({
      status: 'ok',
      durationMs: 12_500,
    });
  });

  it('отдаёт invalid на пустом/битом ответе', async () => {
    callbackSuccess('not-a-number\n');
    await expect(makeProbe().probeMs(Buffer.from('audio'), 'voice.webm')).resolves.toEqual({
      status: 'invalid',
    });
  });
});
