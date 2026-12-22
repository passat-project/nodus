import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { AttachmentsService } from '../messages/attachments.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

const OWNER = '00000000-0000-4000-8000-000000000001';
const FILE_ID = '00000000-0000-4000-8000-00000000000f';
const TX = {} as TransactionClient;

function makeService(
  probeOutcome?:
    | {
        status: 'ok';
        probe: { durationMs: number | null; streamIndex: number; codecName: string | null };
        waveform: number[] | null;
      }
    | { status: 'invalid'; reason: 'no_audio_stream' | 'too_long' }
    | { status: 'busy' }
    | { status: 'unavailable' },
) {
  const storage = {
    save: vi.fn(async () => ({ fileId: FILE_ID })),
    remove: vi.fn(async () => undefined),
  };
  const repo = {
    countUnclaimed: vi.fn(async () => 0),
    lockPendingLimit: vi.fn(async () => undefined),
    findStaleUnclaimed: vi.fn(async () => []),
    deleteUnclaimedByIds: vi.fn(async () => undefined),
    insertAttachment: vi.fn(async (data: Record<string, unknown>) => ({
      ...data,
      thumbFileId: null,
    })),
  };
  const signedUrls = { fileContentUrl: (id: string) => `/api/v1/files/${id}/content` };
  const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const txRunner = { run: vi.fn((fn: (tx: TransactionClient) => Promise<unknown>) => fn(TX)) };
  const voiceProbe = probeOutcome
    ? { probeStoredFile: vi.fn(async () => probeOutcome) }
    : undefined;
  const service = new AttachmentsService(
    storage as never,
    repo as never,
    signedUrls as never,
    { enqueue: vi.fn() } as never,
    { generateFor: vi.fn() } as never,
    logger as never,
    txRunner as never,
    voiceProbe as never,
  );
  return { service, repo, storage, voiceProbe };
}

describe('AttachmentsService — голосовые сообщения (#1172)', () => {
  it('нормализует mime, сохраняет waveform, задел транскрибации и авторитетную длительность ffprobe', async () => {
    const { service, repo } = makeService({
      status: 'ok',
      probe: { durationMs: 14_500, streamIndex: 0, codecName: 'opus' },
      waveform: null,
    });
    const dto = await service.upload(
      OWNER,
      {
        name: 'voice.webm',
        mime: 'audio/webm;codecs=opus',
        size: 12_345,
        durationMs: 14_200,
        kind: 'voice',
        waveform: JSON.stringify([10, 50, 90]),
      },
      Readable.from([Buffer.from('audio')]),
    );
    expect(dto.kind).toBe('voice');
    expect(dto.mime).toBe('audio/webm');
    expect(dto.durationMs).toBe(14_500);
    expect(dto.waveform).toEqual([10, 50, 90]);
    expect(dto.listened).toBe(true);
    expect(dto.transcriptStatus).toBe('none');
    expect(repo.insertAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'voice',
        mime: 'audio/webm',
        durationMs: 14_500,
        waveform: [10, 50, 90],
        transcriptStatus: 'none',
      }),
      TX,
    );
  });

  it('отклоняет неподдерживаемый mime и превышение 10 минут до записи в хранилище', async () => {
    const { service, storage } = makeService();
    await expect(
      service.upload(
        OWNER,
        { name: 'bad.svg', mime: 'image/svg+xml', size: 100, kind: 'voice' },
        Readable.from([Buffer.from('x')]),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.upload(
        OWNER,
        {
          name: 'long.webm',
          mime: 'audio/webm',
          size: 100,
          durationMs: 11 * 60 * 1000,
          kind: 'voice',
        },
        Readable.from([Buffer.from('x')]),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(storage.save).not.toHaveBeenCalled();
  });

  it('откатывает объект хранилища, если ffprobe не нашёл аудиопоток', async () => {
    const { service, storage, repo } = makeService({
      status: 'invalid',
      reason: 'no_audio_stream',
    });
    await expect(
      service.upload(
        OWNER,
        { name: 'fake.webm', mime: 'audio/webm', size: 200, durationMs: 3000, kind: 'voice' },
        Readable.from([Buffer.from('not-audio')]),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(repo.insertAttachment).not.toHaveBeenCalled();
    expect(storage.remove).toHaveBeenCalledWith([FILE_ID]);
  });

  it('подставляет серверную волну при отсутствии клиентской и отклоняет busy с 429 RATE_LIMITED', async () => {
    const serverWave = [10, 40, 80, 30];
    const okCtx = makeService({
      status: 'ok',
      probe: { durationMs: 5_000, streamIndex: 0, codecName: 'opus' },
      waveform: serverWave,
    });
    const dto = await okCtx.service.upload(
      OWNER,
      { name: 'voice.webm', mime: 'audio/webm', size: 1024, kind: 'voice' },
      Readable.from([Buffer.from('audio')]),
    );
    expect(okCtx.voiceProbe?.probeStoredFile).toHaveBeenCalledWith(FILE_ID, { needWaveform: true });
    expect(dto.waveform).toEqual(serverWave);

    const busyCtx = makeService({ status: 'busy' });
    await expect(
      busyCtx.service.upload(
        OWNER,
        { name: 'voice.webm', mime: 'audio/webm', size: 1024, kind: 'voice' },
        Readable.from([Buffer.from('audio')]),
      ),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(busyCtx.storage.remove).toHaveBeenCalledWith([FILE_ID]);
  });

  it('в production при недоступном ffprobe (unavailable) отклоняет загрузку fail-closed и удаляет объект (#1711)', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const ctx = makeService({ status: 'unavailable' });
      await expect(
        ctx.service.upload(
          OWNER,
          { name: 'voice.webm', mime: 'audio/webm', size: 1024, kind: 'voice' },
          Readable.from([Buffer.from('audio')]),
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(ctx.repo.insertAttachment).not.toHaveBeenCalled();
      expect(ctx.storage.remove).toHaveBeenCalledWith([FILE_ID]);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
