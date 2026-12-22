import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ClaimedAttachmentRow } from '../messages/message-row.js';
import type { VoiceTranscriberPort } from './voice-transcriber.port.js';
import { MAX_TRANSCRIPT_CHARS, VoiceTranscribeService } from './voice-transcribe.service.js';

/** Модульные тесты `VoiceTranscribeService` (#1241). */
function makeDeps(available = true) {
  const transcriber: VoiceTranscriberPort = {
    isAvailable: vi.fn(() => available),
    transcribe: vi.fn().mockResolvedValue({ text: 'Текст расшифровки', transcriptionMs: 320 }),
  };
  const repo = {
    markAttachmentsPending: vi.fn().mockResolvedValue(undefined),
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
  const queue = {
    enqueue: vi.fn().mockResolvedValue(undefined),
    enqueueRetry: vi.fn().mockResolvedValue(undefined),
  };
  const tx = {} as TransactionClient;
  const txRunner = {
    run: vi.fn(async <T>(fn: (t: TransactionClient) => Promise<T>) => fn(tx)),
  };
  const eventBus = {
    emit: vi.fn().mockResolvedValue(undefined),
  };
  const logger = {
    setContext: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };
  const service = new VoiceTranscribeService(
    transcriber,
    repo as never,
    conversations as never,
    queue as never,
    txRunner as never,
    eventBus as never,
    logger as never,
  );
  return { service, transcriber, repo, conversations, queue, tx, txRunner, eventBus };
}

function voiceRow(overrides: Partial<ClaimedAttachmentRow> = {}): ClaimedAttachmentRow {
  return {
    id: 'att-1',
    fileId: 'file-1',
    name: 'voice.webm',
    size: 4096,
    mime: 'audio/webm',
    kind: 'voice',
    width: null,
    height: null,
    durationMs: 30_000,
    waveform: [10, 50, 90],
    transcriptStatus: 'none',
    transcriptText: null,
    thumbFileId: null,
    ...overrides,
  };
}

describe('VoiceTranscribeService (#1241)', () => {
  it('shouldAutoTranscribe учитывает доступность STT, kind=voice и лимит 15 минут', () => {
    const { service } = makeDeps(true);
    expect(service.shouldAutoTranscribe({ kind: 'voice', durationMs: 900_000 })).toBe(true);
    expect(service.shouldAutoTranscribe({ kind: 'voice', durationMs: 900_001 })).toBe(false);
    expect(service.shouldAutoTranscribe({ kind: 'voice', durationMs: null })).toBe(true);
    expect(service.shouldAutoTranscribe({ kind: 'file', durationMs: 10_000 })).toBe(false);

    const disabled = makeDeps(false).service;
    expect(disabled.shouldAutoTranscribe({ kind: 'voice', durationMs: 10_000 })).toBe(false);
  });

  it('markPendingForSend переводит подходящие голосовые в pending в транзакции отправки', async () => {
    const { service, repo, tx } = makeDeps(true);
    const input = [
      voiceRow({ id: 'att-ok', durationMs: 20_000 }),
      voiceRow({ id: 'att-long', durationMs: 1_200_000 }),
      voiceRow({ id: 'att-img', kind: 'image', durationMs: null }),
    ];

    const out = await service.markPendingForSend(input, tx);
    expect(repo.markAttachmentsPending).toHaveBeenCalledWith(['att-ok'], tx);
    expect(out.find((a) => a.id === 'att-ok')?.transcriptStatus).toBe('pending');
    expect(out.find((a) => a.id === 'att-long')?.transcriptStatus).toBe('none');
  });

  it('processJob расшифровывает файл, обновляет только неконфиденциальные копии и не кладёт transcriptText в events.payload', async () => {
    const { service, repo, eventBus, tx } = makeDeps(true);
    repo.findAttachmentForTranscription.mockResolvedValue({
      id: 'att-1',
      messageId: 'msg-1',
      conversationId: 'conv-1',
      fileId: 'file-1',
      mime: 'audio/webm',
      durationMs: 18_000,
      transcriptStatus: 'pending',
      transcriptText: null,
      deleted: false,
    });
    repo.findLiveCandidatesByFileId.mockResolvedValue([
      { attachmentId: 'att-1', messageId: 'msg-1', conversationId: 'conv-1' },
      { attachmentId: 'att-copy', messageId: 'msg-copy', conversationId: 'conv-2' },
    ]);
    repo.applyTranscriptionByAttachmentIds.mockResolvedValue([
      { attachmentId: 'att-1', messageId: 'msg-1', conversationId: 'conv-1' },
      { attachmentId: 'att-copy', messageId: 'msg-copy', conversationId: 'conv-2' },
    ]);

    await service.processJob('att-1', 'file-1');

    expect(repo.applyTranscriptionByAttachmentIds).toHaveBeenCalledWith(
      ['att-1', 'att-copy'],
      'ready',
      'Текст расшифровки',
      tx,
    );
    expect(eventBus.emit).toHaveBeenCalledTimes(2);
    expect(eventBus.emit).toHaveBeenNthCalledWith(
      1,
      tx,
      CHAT_EVENTS.VOICE_TRANSCRIBED,
      {
        conversationId: 'conv-1',
        messageId: 'msg-1',
        attachmentId: 'att-1',
        transcriptStatus: 'ready',
        transcriptionMs: 320,
      },
      { aggregateType: 'conversation', aggregateId: 'conv-1' },
    );
  });

  it('markFailedByFileId фиксирует failed и рассылает событие участникам беседы без transcriptText', async () => {
    const { service, repo, eventBus, tx } = makeDeps(true);
    repo.findLiveCandidatesByFileId.mockResolvedValue([
      { attachmentId: 'att-1', messageId: 'msg-1', conversationId: 'conv-1' },
    ]);
    repo.applyTranscriptionByAttachmentIds.mockResolvedValue([
      { attachmentId: 'att-1', messageId: 'msg-1', conversationId: 'conv-1' },
    ]);

    await service.markFailedByFileId('file-1');

    expect(repo.applyTranscriptionByAttachmentIds).toHaveBeenCalledWith(
      ['att-1'],
      'failed',
      null,
      tx,
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      tx,
      CHAT_EVENTS.VOICE_TRANSCRIBED,
      expect.objectContaining({ transcriptStatus: 'failed' }),
      { aggregateType: 'conversation', aggregateId: 'conv-1' },
    );
  });

  it('retry отказывает нечлену беседы (404) и при выключенном STT (409)', async () => {
    const deps = makeDeps(true);
    deps.conversations.findMembership.mockResolvedValue(null);
    await expect(deps.service.retry('u-1', 'conv-1', 'msg-1', 'att-1')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    const disabled = makeDeps(false);
    await expect(disabled.service.retry('u-1', 'conv-1', 'msg-1', 'att-1')).rejects.toBeInstanceOf(
      DomainException,
    );
  });

  it('retry переводит failed в pending, эмитит событие и ставит задачу в очередь; для ready возвращает идемпотентно', async () => {
    const { service, repo, queue, eventBus } = makeDeps(true);
    repo.tryMarkForRetry.mockResolvedValueOnce({
      kind: 'ok',
      attachmentId: 'att-1',
      fileId: 'file-1',
      transcriptStatus: 'pending',
      transcriptText: null,
      changed: true,
    });

    const res = await service.retry('u-1', 'conv-1', 'msg-1', 'att-1');
    expect(res).toEqual({ attachmentId: 'att-1', transcriptStatus: 'pending' });
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(queue.enqueueRetry).toHaveBeenCalledWith('att-1', 'file-1');

    // Повторный вызов, когда уже готово — без новой задачи и события.
    repo.tryMarkForRetry.mockResolvedValueOnce({
      kind: 'ok',
      attachmentId: 'att-1',
      fileId: 'file-1',
      transcriptStatus: 'ready',
      transcriptText: 'Уже готово',
      changed: false,
    });
    const resReady = await service.retry('u-1', 'conv-1', 'msg-1', 'att-1');
    expect(resReady).toEqual({
      attachmentId: 'att-1',
      transcriptStatus: 'ready',
      transcriptText: 'Уже готово',
    });
    expect(queue.enqueueRetry).toHaveBeenCalledTimes(1);
  });

  it('retry отклоняет not_retryable (409) и ограничивает частые повторы (429 RATE_LIMITED)', async () => {
    const { service, repo } = makeDeps(true);
    repo.tryMarkForRetry.mockResolvedValueOnce({
      kind: 'not_retryable',
      reason: 'not_failed',
    });
    await expect(service.retry('u-1', 'conv-1', 'msg-1', 'att-none')).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });

    repo.tryMarkForRetry.mockResolvedValue({
      kind: 'ok',
      attachmentId: 'att-spam',
      fileId: 'file-spam',
      transcriptStatus: 'pending',
      transcriptText: null,
      changed: true,
    });
    await service.retry('u-1', 'conv-1', 'msg-1', 'att-spam');
    await service.retry('u-1', 'conv-1', 'msg-1', 'att-spam');
    await service.retry('u-1', 'conv-1', 'msg-1', 'att-spam');
    await expect(service.retry('u-1', 'conv-1', 'msg-1', 'att-spam')).rejects.toMatchObject({
      code: ErrorCode.RATE_LIMITED,
    });
  });

  it('processJob обрезает аномально длинный текст расшифровки до MAX_TRANSCRIPT_CHARS', async () => {
    const { service, transcriber, repo, tx } = makeDeps(true);
    vi.mocked(transcriber.transcribe).mockResolvedValueOnce({
      text: 'я'.repeat(MAX_TRANSCRIPT_CHARS + 500),
      transcriptionMs: 410,
    });
    repo.findAttachmentForTranscription.mockResolvedValue({
      id: 'att-big',
      messageId: 'msg-1',
      conversationId: 'conv-1',
      fileId: 'file-big',
      mime: 'audio/webm',
      durationMs: 60_000,
      transcriptStatus: 'pending',
      transcriptText: null,
      deleted: false,
    });
    repo.findLiveCandidatesByFileId.mockResolvedValue([
      { attachmentId: 'att-big', messageId: 'msg-1', conversationId: 'conv-1' },
    ]);
    repo.applyTranscriptionByAttachmentIds.mockResolvedValue([]);

    await service.processJob('att-big', 'file-big');
    expect(repo.applyTranscriptionByAttachmentIds).toHaveBeenCalledWith(
      ['att-big'],
      'ready',
      'я'.repeat(MAX_TRANSCRIPT_CHARS),
      tx,
    );
  });

  it('processJob и retry блокируют расшифровку в конфиденциальных беседах и очищают конфиденциальные копии (#1711)', async () => {
    const deps = makeDeps(true);
    const projectReader = {
      knowledgeStates: vi.fn().mockResolvedValue(new Map([['p-secret', { visibility: 'secret' }]])),
    };
    const secretService = new VoiceTranscribeService(
      deps.transcriber,
      deps.repo as never,
      deps.conversations as never,
      deps.queue as never,
      deps.txRunner as never,
      deps.eventBus as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
      undefined,
      undefined,
      projectReader as never,
    );
    deps.conversations.findTypeAndPermissions.mockResolvedValue({
      type: 'project_chat',
      projectId: 'p-secret',
      permissions: null,
    });

    await expect(secretService.retry('u-1', 'conv-sec', 'msg-1', 'att-1')).rejects.toMatchObject({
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
    await secretService.processJob('att-sec', 'file-sec');
    expect(deps.transcriber.transcribe).not.toHaveBeenCalled();
    expect(deps.repo.clearAttachmentsTranscript).toHaveBeenCalledWith(['att-sec'], deps.tx);
  });
});
