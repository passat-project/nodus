import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { VoiceProbeService } from './voice-probe.service.js';
import type { VideoTools } from '../messages/video-thumbnail.js';

function makeService(hasGet = true) {
  const storage = hasGet
    ? {
        get: vi.fn(async () => ({
          stream: Readable.from([Buffer.from('fake-audio')]),
          mime: 'audio/webm',
          name: 'voice.webm',
          size: 10,
        })),
      }
    : {};
  const logger = {
    setContext: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
  };
  return new VoiceProbeService(storage as never, logger as never);
}

describe('VoiceProbeService (#1172)', () => {
  it('возвращает ok и длительность при валидном аудиопотоке с -protocol_whitelist file', async () => {
    const service = makeService();
    const run = vi.fn(async () => ({
      stdout: JSON.stringify({
        streams: [{ codec_type: 'audio', codec_name: 'opus', duration: '15.2' }],
        format: { duration: '15.25' },
      }),
      stderr: '',
    }));
    const tools: VideoTools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', run };

    const result = await service.probeStoredFile('file-1', tools);
    expect(result).toEqual({
      status: 'ok',
      probe: { durationMs: 15_250, streamIndex: 0, codecName: 'opus' },
    });
    expect(run).toHaveBeenCalledWith(
      'ffprobe',
      expect.arrayContaining(['-protocol_whitelist', 'file', '-print_format', 'json']),
      expect.any(Number),
    );
  });

  it('возвращает invalid no_audio_stream, если в контейнере нет аудио', async () => {
    const service = makeService();
    const tools: VideoTools = {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      run: vi.fn(async () => ({
        stdout: JSON.stringify({ streams: [{ codec_type: 'video' }] }),
        stderr: '',
      })),
    };
    expect(await service.probeStoredFile('file-2', tools)).toEqual({
      status: 'invalid',
      reason: 'no_audio_stream',
    });
  });

  it('возвращает invalid too_long при превышении лимита 10 минут', async () => {
    const service = makeService();
    const tools: VideoTools = {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      run: vi.fn(async () => ({
        stdout: JSON.stringify({
          streams: [{ codec_type: 'audio', codec_name: 'opus' }],
          format: { duration: '720' },
        }),
        stderr: '',
      })),
    };
    expect(await service.probeStoredFile('file-3', tools)).toEqual({
      status: 'invalid',
      reason: 'too_long',
    });
  });

  it('возвращает unavailable, если бинарь ffprobe отсутствует на хосте (ENOENT)', async () => {
    const service = makeService();
    const enoent = Object.assign(new Error('spawn ffprobe ENOENT'), { code: 'ENOENT' });
    const tools: VideoTools = {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      run: vi.fn(async () => {
        throw enoent;
      }),
    };
    expect(await service.probeStoredFile('file-4', tools)).toEqual({ status: 'unavailable' });
  });
});
