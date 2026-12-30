import { Inject, Injectable, Optional } from '@nestjs/common';
import { CHAT_EVENTS, ErrorCode, type VoiceTranscribeRetryResult } from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  LETTER_CHAT_READER,
  type LetterChatReader,
} from '../../correspondence/ports/letter-chat-reader.port.js';
import {
  PROJECT_CHAT_READER,
  PROJECT_READER,
  type ProjectChatReader,
  type ProjectReader,
} from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER, type TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import { ConversationsRepository } from '../conversations/conversations.repository.js';
import type { ClaimedAttachmentRow } from '../messages/message-row.js';
import { isConfidentialConversation } from '../messages/messages-send-prepare.js';
import { assertProjectConversationAccess } from '../messages/project-conversation-access.helper.js';
import {
  assertTaskConversationAccess,
  normalizeTaskChatActor,
  type TaskChatActor,
} from '../messages/task-conversation-access.helper.js';
import { VOICE_TRANSCRIBER, type VoiceTranscriberPort } from './voice-transcriber.port.js';
import { partitionVoiceCandidatesByPrivacy } from './voice-transcribe-privacy.helper.js';
import { VoiceTranscribeQueue } from './voice-transcribe.queue.js';
import { VoiceTranscribeRepository } from './voice-transcribe.repository.js';

/** Дефолтный лимит авто-транскрибации (вердикт владельца 04.12.2026: 15 минут). */
export const DEFAULT_STT_MAX_DURATION_MS = 15 * 60 * 1000;

/** Потолок длины сохраняемой расшифровки (символов — защита БД, outbox и WS). */
export const MAX_TRANSCRIPT_CHARS = 32_000;

/** Параметры скользящего окна троттлинга ручных повторов (защита очереди GPU). */
const RETRY_WINDOW_MS = 10 * 60 * 1000;
const RETRY_MAX_PER_ATTACHMENT = 3;
const RETRY_MAX_PER_USER = 10;

/** Очищает устаревшие отметки времени в скользящем окне и возвращает актуальные. */
function pruneWindow(map: Map<string, number[]>, key: string, now: number): number[] {
  const fresh = (map.get(key) ?? []).filter((ts) => ts > now - RETRY_WINDOW_MS);
  if (fresh.length === 0) map.delete(key);
  else map.set(key, fresh);
  return fresh;
}

function readMaxDurationMs(): number {
  const raw = Number(process.env.STT_MAX_DURATION_MS);
  return Number.isFinite(raw) && raw >= 1_000 && raw <= 3_600_000
    ? Math.round(raw)
    : DEFAULT_STT_MAX_DURATION_MS;
}

/**
 * Сервис транскрибации голосовых сообщений (#1241):
 * - в транзакции отправки (`markPendingForSend`) переводит подходящие голосовые
 *   вложений (`durationMs <= 15 мин` при включённом STT) в `pending`;
 * - в воркере (`processJob`) запускает распознавание, обновляет все копии по
 *   `file_id` и эмитит `chat.voice_transcribed` через outbox (I9);
 * - при исчерпании попыток (`markFailedByFileId`) переводит в `failed` + событие;
 * - на ручном повторе (`retry`) проверяет членство (I8), делает атомарный CAS
 *   и ставит задачу в очередь BullMQ.
 */
@Injectable()
export class VoiceTranscribeService {
  /** Окно ручных повторов по вложению (ключ — `attachmentId`). */
  private readonly retryByAttachment = new Map<string, number[]>();
  /** Окно ручных повторов по пользователю (ключ — `userId`). */
  private readonly retryByUser = new Map<string, number[]>();

  constructor(
    @Inject(VOICE_TRANSCRIBER) private readonly transcriber: VoiceTranscriberPort,
    private readonly repo: VoiceTranscribeRepository,
    private readonly conversations: ConversationsRepository,
    private readonly queue: VoiceTranscribeQueue,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly logger: PinoLogger,
    @Optional() @Inject(LETTER_CHAT_READER) private readonly letterChat?: LetterChatReader,
    @Optional() @Inject(TASK_CHAT_READER) private readonly taskChat?: TaskChatReader,
    @Optional() @Inject(PROJECT_READER) private readonly projectReader?: ProjectReader,
    @Optional() @Inject(PROJECT_CHAT_READER) private readonly projectChat?: ProjectChatReader,
  ) {
    this.logger.setContext(VoiceTranscribeService.name);
  }

  /** Проверяет fail-closed, запрещена ли транскрибация в данной беседе (ADR-0050, #1711). */
  async isConversationConfidential(
    conversationId: string,
    tx?: TransactionClient,
  ): Promise<boolean> {
    return isConfidentialConversation(
      this.conversations,
      this.letterChat,
      this.taskChat,
      conversationId,
      tx,
      this.projectReader,
    );
  }

  /** Включена ли транскрибация на сервере. */
  isAvailable(): boolean {
    return this.transcriber.isAvailable();
  }

  /** Подходит ли вложение под автоматическую транскрибацию при отправке. */
  shouldAutoTranscribe(att: { kind: string; durationMs: number | null }): boolean {
    if (!this.transcriber.isAvailable()) return false;
    if (att.kind !== 'voice') return false;
    const maxMs = readMaxDurationMs();
    return att.durationMs === null || att.durationMs <= maxMs;
  }

  /**
   * Помечает голосовые вложения сообщения как `pending` внутри транзакции
   * отправки и возвращает обновлённый список строк для DTO и `chat.message_sent`.
   */
  async markPendingForSend(
    attachments: ClaimedAttachmentRow[],
    tx: TransactionClient,
  ): Promise<ClaimedAttachmentRow[]> {
    const eligibleIds = attachments
      .filter((att) => this.shouldAutoTranscribe(att))
      .map((att) => att.id);
    if (eligibleIds.length === 0) return attachments;

    await this.repo.markAttachmentsPending(eligibleIds, tx);
    const pendingSet = new Set(eligibleIds);
    return attachments.map((att) =>
      pendingSet.has(att.id) ? { ...att, transcriptStatus: 'pending', transcriptText: null } : att,
    );
  }

  /** Батчево разделяет кандидатов по `file_id` на разрешённых и конфиденциальных в рамках одной транзакции без N+1 (#1711). */
  private partitionCandidatesByPrivacy(
    candidates: readonly import('./voice-transcribe.repository.js').VoiceAttachmentCandidateRow[],
    tx: TransactionClient,
  ) {
    return partitionVoiceCandidatesByPrivacy(
      candidates,
      {
        letterChat: this.letterChat,
        taskChat: this.taskChat,
        projectReader: this.projectReader,
      },
      tx,
    );
  }

  /** Основной шаг воркера BullMQ: распознать аудио и разослать событие по беседам. */
  async processJob(attachmentId: string, fileId: string): Promise<void> {
    if (!this.transcriber.isAvailable()) {
      this.logger.info({ attachmentId, fileId }, 'STT выключен — пропуск задачи транскрибации');
      return;
    }

    const target = await this.repo.findAttachmentForTranscription(attachmentId);
    if (!target || target.deleted) return;
    if (target.transcriptStatus === 'ready') return;

    // ADR-0050 (#1711): в конфиденциальных беседах и секретных проектах STT запрещён.
    if (await this.isConversationConfidential(target.conversationId)) {
      await this.txRunner.run((tx) => this.repo.clearAttachmentsTranscript([target.id], tx));
      this.logger.info(
        { attachmentId, fileId: target.fileId, conversationId: target.conversationId },
        'Пропуск транскрибации: беседа конфиденциальна или относится к секретному проекту',
      );
      return;
    }

    const result = await this.transcriber.transcribe({
      fileId: target.fileId,
      mime: target.mime,
      durationMs: target.durationMs,
      language: 'ru',
    });

    const transcriptText =
      result.text.length > MAX_TRANSCRIPT_CHARS
        ? result.text.slice(0, MAX_TRANSCRIPT_CHARS)
        : result.text;
    if (result.text.length > MAX_TRANSCRIPT_CHARS) {
      this.logger.warn(
        { attachmentId, fileId: target.fileId, rawLength: result.text.length },
        'Текст расшифровки обрезан до потолка MAX_TRANSCRIPT_CHARS',
      );
    }

    await this.txRunner.run(async (tx) => {
      const candidates = await this.repo.findLiveCandidatesByFileId(target.fileId, 'ready', tx);
      const { allowedIds, blockedIds } = await this.partitionCandidatesByPrivacy(candidates, tx);
      if (blockedIds.length > 0) {
        await this.repo.clearAttachmentsTranscript(blockedIds, tx);
      }
      const updated = await this.repo.applyTranscriptionByAttachmentIds(
        allowedIds,
        'ready',
        transcriptText,
        tx,
      );
      for (const row of updated) {
        // Текст расшифровки не пишется в append-only таблицу `events` (ADR-0050, #1711).
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.VOICE_TRANSCRIBED,
          {
            conversationId: row.conversationId,
            messageId: row.messageId,
            attachmentId: row.attachmentId,
            transcriptStatus: 'ready',
            transcriptionMs: result.transcriptionMs ?? null,
          },
          { aggregateType: 'conversation', aggregateId: row.conversationId },
        );
      }
    });

    this.logger.info(
      {
        attachmentId,
        fileId: target.fileId,
        transcriptionMs: result.transcriptionMs,
        textLength: transcriptText.length,
      },
      'Голосовое сообщение расшифровано',
    );
  }

  /** Фиксация окончательного сбоя после исчерпания попыток BullMQ. */
  async markFailedByFileId(fileId: string): Promise<void> {
    await this.txRunner.run(async (tx) => {
      const candidates = await this.repo.findLiveCandidatesByFileId(fileId, 'failed', tx);
      const { allowedIds, blockedIds } = await this.partitionCandidatesByPrivacy(candidates, tx);
      if (blockedIds.length > 0) {
        await this.repo.clearAttachmentsTranscript(blockedIds, tx);
      }
      const updated = await this.repo.applyTranscriptionByAttachmentIds(
        allowedIds,
        'failed',
        null,
        tx,
      );
      for (const row of updated) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.VOICE_TRANSCRIBED,
          {
            conversationId: row.conversationId,
            messageId: row.messageId,
            attachmentId: row.attachmentId,
            transcriptStatus: 'failed',
            transcriptionMs: null,
          },
          { aggregateType: 'conversation', aggregateId: row.conversationId },
        );
      }
    });
  }

  /** Ручной перезапуск транскрибации участником беседы (`POST .../transcribe`). */
  async retry(
    actorOrUserId: string | TaskChatActor,
    conversationId: string,
    messageId: string,
    attachmentId: string,
  ): Promise<VoiceTranscribeRetryResult> {
    const actor = normalizeTaskChatActor(actorOrUserId);
    const userId = actor.id;
    const member = await this.conversations.findMembership(conversationId, userId);
    if (!member) throw DomainException.notFound('Conversation not found');
    await assertTaskConversationAccess(this.conversations, this.taskChat, conversationId, actor);
    await assertProjectConversationAccess(
      this.conversations,
      this.projectChat,
      conversationId,
      actor,
    );
    if (!this.transcriber.isAvailable()) {
      throw DomainException.conflict('Voice transcription is disabled');
    }
    if (await this.isConversationConfidential(conversationId)) {
      throw DomainException.forbidden(
        'Voice transcription is disabled for confidential conversations',
      );
    }

    const now = Date.now();
    const attAttempts = pruneWindow(this.retryByAttachment, attachmentId, now);
    const userAttempts = pruneWindow(this.retryByUser, userId, now);
    if (
      attAttempts.length >= RETRY_MAX_PER_ATTACHMENT ||
      userAttempts.length >= RETRY_MAX_PER_USER
    ) {
      throw new DomainException(ErrorCode.RATE_LIMITED, 'Too many transcription retry requests');
    }

    const maxDurationMs = readMaxDurationMs();
    const mark = await this.txRunner.run(async (tx) => {
      const res = await this.repo.tryMarkForRetry(
        conversationId,
        messageId,
        attachmentId,
        maxDurationMs,
        tx,
      );
      if (res.kind === 'ok' && res.changed) {
        await this.eventBus.emit(
          tx,
          CHAT_EVENTS.VOICE_TRANSCRIBED,
          {
            conversationId,
            messageId,
            attachmentId: res.attachmentId,
            transcriptStatus: 'pending',
            transcriptionMs: null,
          },
          { actorId: userId, aggregateType: 'conversation', aggregateId: conversationId },
        );
      }
      return res;
    });

    if (mark.kind === 'not_found') {
      throw DomainException.notFound('Voice attachment not found');
    }
    if (mark.kind === 'not_retryable') {
      throw DomainException.conflict(
        mark.reason === 'duration_exceeded'
          ? 'Voice attachment exceeds maximum transcription duration'
          : 'Voice attachment cannot be retried in current state',
      );
    }

    if (mark.changed) {
      this.retryByAttachment.set(attachmentId, [...attAttempts, now]);
      this.retryByUser.set(userId, [...userAttempts, now]);
      await this.queue.enqueueRetry(mark.attachmentId, mark.fileId);
    }

    return {
      attachmentId: mark.attachmentId,
      transcriptStatus: mark.transcriptStatus,
      ...(mark.transcriptStatus === 'ready' ? { transcriptText: mark.transcriptText } : {}),
    };
  }
}
