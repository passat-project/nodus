import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { VoiceTranscriberPort } from './voice-transcriber.port.js';
import { VoiceTranscribeService } from './voice-transcribe.service.js';

/** Модульные тесты приватности транскрибации (ADR-0050, #1711). */
describe('VoiceTranscribeService — приватность и батчевая изоляция (#1711)', () => {
  function makeService(projectReader: unknown) {
    const transcriber: VoiceTranscriberPort = {
      isAvailable: vi.fn(() => true),
      transcribe: vi.fn().mockResolvedValue({ text: 'Текст расшифровки', transcriptionMs: 210 }),
    };
    const repo = {
      findAttachmentForTranscription: vi.fn(),
      findLiveCandidatesByFileId: vi.fn().mockResolvedValue([]),
      applyTranscriptionByAttachmentIds: vi.fn().mockResolvedValue([]),
      clearAttachmentsTranscript: vi.fn().mockResolvedValue(undefined),
      tryMarkForRetry: vi.fn(),
    };
    const conversations = {
      findMembership: vi.fn().mockResolvedValue({ role: 'member' }),
      findTypeAndPermissions: vi.fn().mockResolvedValue({
        type: 'group',
        projectId: null,
        permissions: null,
      }),
    };
    const tx = {} as TransactionClient;
    const txRunner = { run: vi.fn(async <T>(fn: (t: TransactionClient) => Promise<T>) => fn(tx)) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const service = new VoiceTranscribeService(
      transcriber,
      repo as never,
      conversations as never,
      { enqueue: vi.fn(), enqueueRetry: vi.fn() } as never,
      txRunner as never,
      eventBus as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
      undefined,
      undefined,
      projectReader as never,
      { canView: vi.fn().mockResolvedValue(true) } as never,
    );
    return { service, transcriber, repo, conversations, tx, eventBus };
  }

  it('retry и processJob блокируют конфиденциальную беседу и очищают вложение', async () => {
    const projectReader = {
      knowledgeStates: vi.fn().mockResolvedValue(new Map([['p-secret', { visibility: 'secret' }]])),
    };
    const deps = makeService(projectReader);
    deps.conversations.findTypeAndPermissions.mockResolvedValue({
      type: 'project_chat',
      projectId: 'p-secret',
      permissions: null,
    });

    await expect(deps.service.retry('u-1', 'conv-sec', 'msg-1', 'att-1')).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    deps.repo.findAttachmentForTranscription.mockResolvedValue({
      id: 'att-sec',
      messageId: 'msg-1',
      conversationId: 'conv-sec',
      fileId: 'file-sec',
      mime: 'audio/webm',
      durationMs: 10_000,
      transcriptStatus: 'pending',
      transcriptText: null,
      deleted: false,
    });
    await deps.service.processJob('att-sec', 'file-sec');
    expect(deps.transcriber.transcribe).not.toHaveBeenCalled();
    expect(deps.repo.clearAttachmentsTranscript).toHaveBeenCalledWith(['att-sec'], deps.tx);
  });

  it('processJob разделяет открытую и конфиденциальную копии одного fileId батчево без N+1', async () => {
    const projectReader = {
      knowledgeStates: vi.fn().mockResolvedValue(new Map([['p-secret', { visibility: 'secret' }]])),
    };
    const deps = makeService(projectReader);
    deps.repo.findAttachmentForTranscription.mockResolvedValue({
      id: 'att-open',
      messageId: 'msg-open',
      conversationId: 'conv-open',
      fileId: 'file-mix',
      mime: 'audio/webm',
      durationMs: 10_000,
      transcriptStatus: 'pending',
      transcriptText: null,
      deleted: false,
    });
    deps.repo.findLiveCandidatesByFileId.mockResolvedValue([
      {
        attachmentId: 'att-open',
        messageId: 'msg-open',
        conversationId: 'conv-open',
        conversationType: 'group',
        letterId: null,
        taskId: null,
        projectId: null,
      },
      {
        attachmentId: 'att-secret-copy',
        messageId: 'msg-sec',
        conversationId: 'conv-sec',
        conversationType: 'project_chat',
        letterId: null,
        taskId: null,
        projectId: 'p-secret',
      },
    ]);
    deps.repo.applyTranscriptionByAttachmentIds.mockResolvedValue([
      { attachmentId: 'att-open', messageId: 'msg-open', conversationId: 'conv-open' },
    ]);

    await deps.service.processJob('att-open', 'file-mix');
    expect(deps.repo.clearAttachmentsTranscript).toHaveBeenCalledWith(['att-secret-copy'], deps.tx);
    expect(deps.repo.applyTranscriptionByAttachmentIds).toHaveBeenCalledWith(
      ['att-open'],
      'ready',
      'Текст расшифровки',
      deps.tx,
    );
  });
});
