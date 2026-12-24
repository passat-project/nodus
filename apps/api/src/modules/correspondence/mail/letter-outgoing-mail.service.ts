import { Inject, Injectable } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  DELIVERY_METHOD_DICTIONARY_CODE,
  DELIVERY_METHOD_EMAIL_CODE,
  type DomainEvent,
  type DomainEventHandler,
  type LetterDeliveryMailInput,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import { LettersRepository } from '../letters/letters.repository.js';
import { formatMessageIdHeader, messageIdOf } from './mail-parser.helpers.js';
import { MAIL_RECEPTION_CONFIG, type MailReceptionConfig } from './mail-reception.config.js';
import {
  SmtpOutboxTransport,
  type SmtpOutboxCallbacks,
  type SmtpOutboxJob,
  type SmtpSendResult,
} from './smtp-outbox.transport.js';

/** Удаляет переводы строк и управляющие символы из почтовых заголовков (защита от CRLF-инъекции). */
function sanitizeMailHeader(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Доменная оркестрация отправки исходящих писем по электронной почте (#464):
 * - проверяет готовность почты (флаг `mail-reception` + SMTP/stub);
 * - формирует задание `SmtpOutboxJob` с заголовками `In-Reply-To`/`References`
 *   при ответе на почтовое входящее и флагом PDF-производной для офисного `main`;
 * - по результату отправки (`onSent` / `onFailed`) записывает `mailMessageId`,
 *   `sentAt`, `sendMethodId` / `sendError` и системно переводит письмо в
 *   «Отправлено» или возвращает в «Готово к отправке».
 */
@Injectable()
export class LetterOutgoingMailService implements SmtpOutboxCallbacks {
  constructor(
    private readonly letters: LettersRepository,
    private readonly transport: SmtpOutboxTransport,
    private readonly flags: FeatureFlagService,
    private readonly txRunner: TransactionRunner,
    @Inject(MAIL_RECEPTION_CONFIG) private readonly config: MailReceptionConfig,
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(LetterOutgoingMailService.name);
  }

  /** Доступна ли отправка исходящего по почте: в stub-режиме всегда да, иначе
   *  нужен включённый флаг `mail-reception` и настроенный SMTP. */
  async canSend(): Promise<boolean> {
    if (this.config.smtpStub) return true;
    if (!this.transport.envReady) return false;
    return this.flags.isEnabled('mail-reception');
  }

  /** Ставит исходящее в очередь BullMQ после коммита перехода «Отправить по почте». */
  async enqueueForLetter(
    letterId: string,
    actorId: string,
    input: LetterDeliveryMailInput,
    recordId?: string,
  ): Promise<void> {
    const letter = await this.letters.findDetailById(letterId);
    // DATA-11: защита от повторной отправки уже отправленного письма.
    if (!letter || letter.deletedAt != null || letter.sentAt != null) return;
    const attachments = await this.letters.attachments(letterId);
    const byId = new Map(attachments.map((a) => [a.id, a]));
    const attachmentFileIds = input.attachmentIds
      .map((id) => byId.get(id)?.fileId)
      .filter((fileId): fileId is string => typeof fileId === 'string');
    const preferPdfFileIds = attachments.filter((a) => a.role === 'main').map((a) => a.fileId);

    // Если исходящее отвечает на почтовое входящее — добавляем In-Reply-To и
    // References в каноническом формате RFC 5322 (`<id>`), чтобы ответ
    // контрагента автоматически склеился в цепочку.
    const headers: Record<string, string> = {};
    const replyRef = await this.letters.replyTo(letterId);
    if (replyRef) {
      const parent = await this.letters.findDetailById(replyRef.id);
      if (parent?.mailMessageId) {
        const cleanParentId = formatMessageIdHeader(parent.mailMessageId);
        if (cleanParentId) headers['In-Reply-To'] = cleanParentId;
        const parentRefs = Array.isArray(parent.mailReferences)
          ? parent.mailReferences
              .filter((item): item is string => typeof item === 'string')
              .map(formatMessageIdHeader)
              .filter((item): item is string => item !== null)
          : [];
        const refs = [...parentRefs, ...(cleanParentId ? [cleanParentId] : [])];
        if (refs.length > 0) headers['References'] = [...new Set(refs)].join(' ');
      }
    }

    const job: SmtpOutboxJob = {
      letterId,
      actorId,
      to: input.to,
      ...(input.cc && input.cc.length > 0 ? { cc: input.cc } : {}),
      subject: sanitizeMailHeader(input.subject),
      text: input.body,
      attachmentFileIds,
      ...(preferPdfFileIds.length > 0 ? { preferPdfFileIds } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
    // Детерминированный jobId по id записи перехода гарантирует идемпотентность
    // постановки в очередь при повторном вызове для того же перехода (#464).
    const jobId = `letter-send-${letterId}-${recordId ?? Date.now()}`;
    await this.transport.enqueue(job, jobId);
  }

  /** Успешная отправка SMTP: записываем Message-ID, дату/способ и переводим в «Отправлено». */
  async onSent(job: SmtpOutboxJob, result: SmtpSendResult): Promise<void> {
    if (!job.letterId) return;
    const emailMethodId = await this.emailDeliveryMethodId();
    await this.txRunner.run(async (tx) => {
      await this.letters.lock(tx, job.letterId!);
      const letter = await this.letters.findDetailById(job.letterId!, tx);
      if (!letter || letter.deletedAt != null || letter.sentAt != null) return;
      const stages = await this.catalog.liveStages(letter.workflowId, tx);
      // DATA-11: сначала системный код `sent`, при переименовании/кастомном маршруте —
      // fallback на финальную успешную стадию (`closed` + `success`).
      const sentStage =
        stages.find((s) => s.code === 'sent') ??
        stages.find((s) => s.systemState === 'closed' && s.outcome === 'success');
      if (!sentStage || letter.stageId === sentStage.id) return;

      await this.letters.update(tx, letter.id, {
        // Нормализуем Message-ID (без `<...>`), чтобы формат совпадал с входящим парсером.
        mailMessageId: messageIdOf(result.messageId),
        sentAt: new Date(),
        ...(emailMethodId ? { sendMethodId: emailMethodId } : {}),
        sendError: null,
      });

      const actorId = job.actorId ?? letter.registrarId ?? letter.createdBy;
      await this.engine.execute(
        tx,
        letter.id,
        'letter',
        { id: actorId, permissions: [] },
        { stageId: sentStage.id },
        { automation: { depth: 1, runSteps: false } },
      );
    });
  }

  /** Окончательный отказ SMTP: сохраняем текст ошибки и возвращаем в «Готово к отправке». */
  async onFailed(job: SmtpOutboxJob, errorMessage: string): Promise<void> {
    if (!job.letterId) return;
    await this.txRunner.run(async (tx) => {
      await this.letters.lock(tx, job.letterId!);
      const letter = await this.letters.findDetailById(job.letterId!, tx);
      if (!letter || letter.deletedAt !== null) return;
      const stages = await this.catalog.liveStages(letter.workflowId, tx);
      // DATA-11: fallback на активную стадию при отсутствии системного кода `ready_to_send`.
      const readyStage =
        stages.find((s) => s.code === 'ready_to_send') ??
        stages.find((s) => s.systemState === 'active' && s.id !== letter.stageId);
      await this.letters.update(tx, letter.id, { sendError: errorMessage });
      if (!readyStage || letter.stageId === readyStage.id) return;

      const actorId = job.actorId ?? letter.registrarId ?? letter.createdBy;
      await this.engine.execute(
        tx,
        letter.id,
        'letter',
        { id: actorId, permissions: [] },
        { stageId: readyStage.id },
        { automation: { depth: 1, runSteps: false } },
      );
    });
  }

  /** Ищет элемент «Электронная почта» в системном справочнике способов отправки. */
  private async emailDeliveryMethodId(): Promise<string | null> {
    const item = await this.dictionaries.activeItemByCode(
      DELIVERY_METHOD_DICTIONARY_CODE,
      DELIVERY_METHOD_EMAIL_CODE,
    );
    return item?.id ?? null;
  }
}

/** Outbox-страховка постановки исходящего в SMTP-очередь (DATA-11): идемпотентна по jobId. */
@Injectable()
export class LetterSendRequestedHandler implements DomainEventHandler<{
  letterId: string;
  actorId: string;
  deliveryMail: LetterDeliveryMailInput;
  transitionRecordId?: string;
}> {
  static readonly eventType = CORRESPONDENCE_EVENTS.LETTER_SEND_REQUESTED;

  constructor(private readonly outgoingMail: LetterOutgoingMailService) {}

  async handle(
    event: DomainEvent<{
      letterId: string;
      actorId: string;
      deliveryMail: LetterDeliveryMailInput;
      transitionRecordId?: string;
    }>,
  ): Promise<void> {
    const { letterId, actorId, deliveryMail, transitionRecordId } = event.payload;
    if (!letterId || !deliveryMail) return;
    await this.outgoingMail.enqueueForLetter(letterId, actorId, deliveryMail, transitionRecordId);
  }
}
