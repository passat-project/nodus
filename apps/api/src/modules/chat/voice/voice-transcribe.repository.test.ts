import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { VoiceTranscribeRepository } from './voice-transcribe.repository.js';

/** Модульные тесты `VoiceTranscribeRepository` (#1241). */
describe('VoiceTranscribeRepository (#1241)', () => {
  it('markAttachmentsPending пропускает пустой список и обновляет непустой', async () => {
    const prisma = { $queryRaw: vi.fn(), $executeRaw: vi.fn() };
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi.fn(),
    } as unknown as TransactionClient;

    const repo = new VoiceTranscribeRepository(prisma as never);
    await repo.markAttachmentsPending([], tx);
    expect(tx.$executeRaw).not.toHaveBeenCalled();

    await repo.markAttachmentsPending(['00000000-0000-4000-8000-000000000001'], tx);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('findAttachmentForTranscription мапит живое вложение и возвращает null без messageId', async () => {
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'att-1',
            messageId: 'msg-1',
            conversationId: 'conv-1',
            fileId: 'file-1',
            mime: 'audio/webm',
            durationMs: 12_000,
            transcriptStatus: 'pending',
            transcriptText: null,
            deletedAt: null,
            obliterated: false,
          },
        ])
        .mockResolvedValueOnce([{ id: 'att-orphan', messageId: null, conversationId: null }]),
    };

    const repo = new VoiceTranscribeRepository(prisma as never);
    const found = await repo.findAttachmentForTranscription('att-1');
    expect(found).toEqual({
      id: 'att-1',
      messageId: 'msg-1',
      conversationId: 'conv-1',
      fileId: 'file-1',
      mime: 'audio/webm',
      durationMs: 12_000,
      transcriptStatus: 'pending',
      transcriptText: null,
      deleted: false,
    });
    expect(await repo.findAttachmentForTranscription('att-orphan')).toBeNull();
  });

  it('applyTranscriptionByFileId возвращает список обновлённых строк для ready и failed', async () => {
    const updated = [{ attachmentId: 'att-1', messageId: 'msg-1', conversationId: 'conv-1' }];
    const tx = { $queryRaw: vi.fn().mockResolvedValue(updated) } as unknown as TransactionClient;
    const repo = new VoiceTranscribeRepository({} as never);

    expect(await repo.applyTranscriptionByFileId('file-1', 'ready', 'Текст', tx)).toEqual(updated);
    expect(await repo.applyTranscriptionByFileId('file-1', 'failed', null, tx)).toEqual(updated);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('tryMarkForRetry возвращает not_found, идемпотентный ready, отклоняет none/длинные и переводит failed в pending', async () => {
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'att-1',
            fileId: 'file-1',
            durationMs: 10_000,
            transcriptStatus: 'ready',
            transcriptText: 'Готово',
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'att-none',
            fileId: 'file-none',
            durationMs: 10_000,
            transcriptStatus: 'none',
            transcriptText: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'att-long',
            fileId: 'file-long',
            durationMs: 950_000,
            transcriptStatus: 'failed',
            transcriptText: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'att-2',
            fileId: 'file-2',
            durationMs: 30_000,
            transcriptStatus: 'failed',
            transcriptText: null,
          },
        ]),
      $executeRaw: vi.fn().mockResolvedValue(1),
    } as unknown as TransactionClient;

    const repo = new VoiceTranscribeRepository({} as never);
    expect(await repo.tryMarkForRetry('c1', 'm1', 'missing', 900_000, tx)).toEqual({
      kind: 'not_found',
    });

    expect(await repo.tryMarkForRetry('c1', 'm1', 'att-1', 900_000, tx)).toEqual({
      kind: 'ok',
      attachmentId: 'att-1',
      fileId: 'file-1',
      transcriptStatus: 'ready',
      transcriptText: 'Готово',
      changed: false,
    });

    expect(await repo.tryMarkForRetry('c1', 'm1', 'att-none', 900_000, tx)).toEqual({
      kind: 'not_retryable',
      reason: 'not_failed',
    });

    expect(await repo.tryMarkForRetry('c1', 'm1', 'att-long', 900_000, tx)).toEqual({
      kind: 'not_retryable',
      reason: 'duration_exceeded',
    });

    expect(await repo.tryMarkForRetry('c1', 'm2', 'att-2', 900_000, tx)).toEqual({
      kind: 'ok',
      attachmentId: 'att-2',
      fileId: 'file-2',
      transcriptStatus: 'pending',
      transcriptText: null,
      changed: true,
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
