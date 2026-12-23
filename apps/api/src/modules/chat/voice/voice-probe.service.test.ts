import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { VoiceProbeService } from './voice-probe.service.js';
import { ToolBinaryNotFoundError, type VideoTools } from '../messages/video-thumbnail.js';

/** Минимальный валидный заголовок WebM (EBML) для прохождения проверки magic bytes. */
const WEBM_SAMPLE = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81,
]);

function makeService(opts: { hasGet?: boolean; sample?: Buffer | null } = {}) {
  const hasGet = opts.hasGet ?? true;
  const sample = opts.sample === undefined ? WEBM_SAMPLE : opts.sample;
  const storage = hasGet
    ? {
        get: vi.fn(async () =>
          sample === null
            ? null
            : {
                stream: Readable.from([sample]),
                mime: 'audio/webm',
                name: 'voice.webm',
                size: sample.length,
              },
        ),
      }
    : {};
  const logger = {
    setContext: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
  };
  return new VoiceProbeService(storage as never, logger as never);
}

describe('VoiceProbeService (#1172, #1711)', () => {
  it('возвращает ok и длительность при валидном аудиопотоке с -protocol_whitelist file и -format_whitelist', async () => {
    const service = makeService();
    const run = vi.fn(async () => ({
      stdout: JSON.stringify({
        streams: [{ codec_type: 'audio', codec_name: 'opus', duration: '15.2' }],
        format: { duration: '15.25', format_name: 'matroska,webm' },
      }),
      stderr: '',
    }));
    const tools: VideoTools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', run };

    const result = await service.probeStoredFile('file-1', tools);
    expect(result).toEqual({
      status: 'ok',
      probe: { durationMs: 15_250, streamIndex: 0, codecName: 'opus' },
      waveform: null,
    });
    expect(run).toHaveBeenCalledWith(
      'ffprobe',
      expect.arrayContaining([
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        expect.stringContaining('webm'),
        '-probesize',
        '1000000',
        '-analyzeduration',
        '2000000',
        '-print_format',
        'json',
      ]),
      expect.any(Number),
    );
  });

  it('отклоняет файл с неподходящими magic bytes до вызова ffprobe', async () => {
    const service = makeService({ sample: Buffer.from('not-an-audio-container-payload') });
    const run = vi.fn();
    const tools: VideoTools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', run };
    expect(await service.probeStoredFile('file-bad-magic', tools)).toEqual({
      status: 'invalid',
      reason: 'no_audio_stream',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('возвращает invalid при отсутствии объекта в хранилище (storage.get === null)', async () => {
    const service = makeService({ sample: null });
    const run = vi.fn();
    const tools: VideoTools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', run };
    expect(await service.probeStoredFile('file-missing', tools)).toEqual({
      status: 'invalid',
      reason: 'no_audio_stream',
    });
    expect(run).not.toHaveBeenCalled();
  });

  it('возвращает invalid no_audio_stream, если в контейнере нет аудио', async () => {
    const service = makeService();
    const tools: VideoTools = {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      run: vi.fn(async () => ({
        stdout: JSON.stringify({
          streams: [{ codec_type: 'video' }],
          format: { format_name: 'matroska,webm' },
        }),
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
          format: { duration: '720', format_name: 'matroska,webm' },
        }),
        stderr: '',
      })),
    };
    expect(await service.probeStoredFile('file-3', tools)).toEqual({
      status: 'invalid',
      reason: 'too_long',
    });
  });

  it('возвращает unavailable только при ToolBinaryNotFoundError, а stderr со словом ENOENT трактует как invalid', async () => {
    const service = makeService();
    const missingBinTools: VideoTools = {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      run: vi.fn(async () => {
        throw new ToolBinaryNotFoundError('ffprobe');
      }),
    };
    expect(await service.probeStoredFile('file-4', missingBinTools)).toEqual({
      status: 'unavailable',
    });

    const stderrEnoentTools: VideoTools = {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      run: vi.fn(async () => {
        throw new Error('ffprobe exited 1: ENOENT while reading referenced segment');
      }),
    };
    expect(await service.probeStoredFile('file-5', stderrEnoentTools)).toEqual({
      status: 'invalid',
      reason: 'no_audio_stream',
    });
  });

  it('вычисляет серверные пики волны через ffmpeg при needWaveform=true', async () => {
    const service = makeService();
    const run = vi.fn(async (bin: string, args: string[]) => {
      if (bin === 'ffprobe') {
        return {
          stdout: JSON.stringify({
            streams: [{ codec_type: 'audio', codec_name: 'opus' }],
            format: { duration: '4.0', format_name: 'matroska,webm' },
          }),
          stderr: '',
        };
      }
      // Записываем синтетический mono 16-bit PCM в выходной путь, переданный последним аргументом.
      const pcmOut = args[args.length - 1]!;
      const pcm = Buffer.alloc(128 * 2);
      for (let i = 0; i < 128; i += 1) {
        pcm.writeInt16LE(i < 64 ? 20_000 : 2_000, i * 2);
      }
      await writeFile(pcmOut, pcm);
      return { stdout: '', stderr: '' };
    });
    const tools: VideoTools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', run };

    const result = await service.probeStoredFile('file-wave', { needWaveform: true, tools });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.waveform).toHaveLength(64);
      expect(result.waveform![0]!).toBeGreaterThan(result.waveform![60]!);
    }
    expect(run).toHaveBeenCalledWith(
      'ffmpeg',
      expect.arrayContaining(['-protocol_whitelist', 'file', '-ac', '1', '-f', 's16le']),
      expect.any(Number),
    );
  });

  it('возвращает status=busy при переполнении семафора параллельных проб (security)', async () => {
    const service = makeService();
    service.setConcurrencyLimitsForTests(1, 0);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tools: VideoTools = {
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      run: vi.fn(async () => {
        await gate;
        return {
          stdout: JSON.stringify({
            streams: [{ codec_type: 'audio', codec_name: 'opus' }],
            format: { duration: '2.0', format_name: 'matroska,webm' },
          }),
          stderr: '',
        };
      }),
    };

    const first = service.probeStoredFile('file-a', { tools });
    const second = await service.probeStoredFile('file-b', { tools });
    expect(second).toEqual({ status: 'busy' });

    release();
    expect((await first).status).toBe('ok');
  });
});
