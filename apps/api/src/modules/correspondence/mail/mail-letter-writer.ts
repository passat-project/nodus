import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  LETTER_LIMITS,
  RECEIPT_METHOD_CODES,
  SystemDictionary,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import {
  DICTIONARY_READER,
  type DictionaryReader,
} from '../../dictionaries/ports/dictionary-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { LetterAudienceService } from '../events/letter-audience.service.js';
import { LetterBodyPdfQueue } from './body-pdf/letter-body-pdf.queue.js';
import { LetterThreadingService } from '../letters/letter-threading.service.js';
import { LettersRepository } from '../letters/letters.repository.js';
import type { MailClient } from './mail-client.port.js';
import { waitForStreamsClosed } from './mail-parser.helpers.js';
import type { ParsedMail } from './mail-parser.service.js';
import { MAIL_RECEPTION_CONFIG, type MailReceptionConfig } from './mail-reception.config.js';
import { MailParserService } from './mail-parser.service.js';
import { createPoisonLetterPlaceholder } from './mail-poison-placeholder.helper.js';
import {
  MAIL_SPOOL_IDLE_TIMEOUT_MS,
  MAIL_SPOOL_MAX_TIMEOUT_MS,
  spoolMailSource,
} from './mail-source-spool.js';

export { MAIL_SPOOL_IDLE_TIMEOUT_MS, MAIL_SPOOL_MAX_TIMEOUT_MS };

/** Системный автор приёма почты: createdBy и владелец файлов — plain UUID
 *  без FK (у письма нет FK на directory). */
export const MAIL_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000056';

/** Результат обработки одного письма циклом. */
export interface LetterWriteOutcome {
  /** Курсор двигать (обработано, пропущено как дубль или исчезло). */
  advance: boolean;
  /** Создано письмо (для лога цикла). */
  created: boolean;
}

/**
 * Запись одного принятого письма (#56, Р3): исходник — во временный файл
 * (размер известен до записи в хранилище, память не растёт), разбор —
 * событийный с дедупом Message-ID ДО записи файлов; тела и вложения — в
 * FILE_STORAGE; письмо, вложения, авто-связь «ответ на», курсор и outbox
 * `letter_received` — ОДНОЙ транзакцией; при отказе транзакции файлы
 * компенсируются (паттерн #55). Битое письмо не блокирует очередь: создаётся
 * с флагом parseIssue и без файлов (анти-яд).
 */
@Injectable()
export class MailLetterWriter {
  constructor(
    private readonly repo: LettersRepository,
    private readonly threading: LetterThreadingService,
    @Inject(MAIL_RECEPTION_CONFIG) private readonly reception: MailReceptionConfig,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly parser: MailParserService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Inject(DICTIONARY_READER) private readonly dictionaries: DictionaryReader,
    private readonly bodyPdf: LetterBodyPdfQueue,
    @Optional() private readonly audience?: LetterAudienceService,
  ) {}

  async write(
    client: MailClient,
    uid: bigint,
    /** Курсор — той же транзакцией, что и письмо (Р3). */
    onLastUid: (tx: TransactionClient, uid: bigint) => Promise<void>,
  ): Promise<LetterWriteOutcome> {
    // Создаём временную директорию ДО `client.source()`, чтобы не открывать окно обрыва
    // потока между стартом скачивания IMAP и подпиской на события в `spool()`.
    const dir = await mkdtemp(join(tmpdir(), 'nodus-mail-'));
    const emlPath = join(dir, 'letter.eml');
    try {
      // Передаём `sourceMaxBytes + 1`, чтобы отличить ровно-предельное письмо от тихо
      // усечённого `LimitedPassthrough` внутри imapflow.
      const raw = await client.source(uid, this.reception.sourceMaxBytes + 1);
      if (!raw) return { advance: true, created: false };
      const emlBytes = await spoolMailSource(raw, emlPath, {
        maxBytes: this.reception.sourceMaxBytes,
      });
      const internalDate = (await client.internalDateOf(uid)) ?? new Date();
      const truncatedSource = emlBytes > this.reception.sourceMaxBytes;
      const outcome = await this.parser.parse(
        createReadStream(emlPath),
        async (messageId) => (messageId ? !(await this.repo.mailMessageIdTaken(messageId)) : true),
        {
          emlSizeBytes: emlBytes,
          workDir: dir,
          maxAttachments: truncatedSource ? 0 : LETTER_LIMITS.mailFiles,
        },
      );
      // Дубль Message-ID: не создано ни строки, ни байта в хранилище.
      if (outcome.skipped) return { advance: true, created: false };
      const mail = outcome.mail!;
      // Усечённый по потолку `.eml` мог оборвать вложения на середине — не сохраняем
      // обрезанные файлы в S3 и не отправляем битый PDF в OCR.
      if (truncatedSource) {
        mail.attachments = [];
        mail.parseIssue = true;
      }
      await this.persist(mail, uid, internalDate, emlPath, emlBytes, onLastUid);
      return { advance: true, created: true };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Создаёт письмо-заглушку с флагом `mailParseIssue` для проблемного UID. */
  writePoisonPlaceholder(
    uid: bigint,
    onLastUid: (tx: TransactionClient, uid: bigint) => Promise<void>,
  ): Promise<void> {
    return createPoisonLetterPlaceholder(
      {
        repo: this.repo,
        txRunner: this.txRunner,
        eventBus: this.eventBus,
        catalog: this.catalog,
        dictionaries: this.dictionaries,
        audience: this.audience,
        systemUserId: MAIL_SYSTEM_USER_ID,
      },
      uid,
      onLastUid,
    );
  }

  private async persist(
    mail: ParsedMail,
    uid: bigint,
    internalDate: Date,
    emlPath: string,
    emlBytes: number,
    onLastUid: (tx: TransactionClient, uid: bigint) => Promise<void>,
  ): Promise<void> {
    const type = await this.catalog.resolveTypeByCode('letter-incoming', { category: 'letter' });
    if (!type) throw new Error('Тип «Входящее письмо» не найден (каталог процессов)');
    const stages = await this.catalog.liveStages(type.workflowId);
    const initial = stages.find((stage) => stage.isInitial);
    if (!initial) throw new Error('У маршрута входящего письма нет начальной стадии');
    const receipt = await this.dictionaries.activeItemByCode(
      SystemDictionary.RECEIPT_METHOD,
      RECEIPT_METHOD_CODES.email,
    );

    const storageIncomplete =
      mail.parseIssue ||
      mail.attachmentsTruncated ||
      emlBytes > this.reception.sourceMaxBytes ||
      mail.attachments.length > LETTER_LIMITS.mailFiles;

    const saved: string[] = [];
    const rows: {
      fileId: string;
      role: string;
      sortOrder: number;
      contentId: string | null;
      inline: boolean;
    }[] = [];
    let order = 0;
    const put = async (
      role: string,
      name: string,
      mime: string,
      size: number,
      content: Readable,
      contentId: string | null = null,
      inline = false,
    ): Promise<void> => {
      try {
        const { fileId } = await this.storage.save(
          { ownerId: MAIL_SYSTEM_USER_ID, name, mime, size },
          content,
        );
        saved.push(fileId);
        rows.push({ fileId, role, sortOrder: order++, contentId, inline });
      } catch (error) {
        if (!content.destroyed) content.destroy();
        // Ждём закрытия файлового ReadStream до rm(dir) в finally — защита от EBUSY на Windows.
        await waitForStreamsClosed([content]);
        throw error;
      }
    };

    try {
      // Тело — нормализованный UTF-8 (html приоритет); исходник — по потолку;
      // первый PDF — главный документ; приложения — до лимита (флаг сверх).
      if (!mail.parseIssue && mail.html) {
        await put(
          'body',
          'Текст письма.html',
          'text/html',
          Buffer.byteLength(mail.html),
          Readable.from([mail.html]),
        );
      } else if (!mail.parseIssue && mail.text) {
        await put(
          'body',
          'Текст письма.txt',
          'text/plain',
          Buffer.byteLength(mail.text),
          Readable.from([mail.text]),
        );
      }
      if (!mail.parseIssue && emlBytes <= this.reception.sourceMaxBytes) {
        await put(
          'source',
          'Исходное письмо.eml',
          'message/rfc822',
          emlBytes,
          createReadStream(emlPath),
        );
      }
      const keep = mail.parseIssue ? [] : mail.attachments.slice(0, LETTER_LIMITS.mailFiles);
      const pdfIndex = keep.findIndex(
        (attachment) =>
          !attachment.inline &&
          (attachment.mime.toLowerCase() === 'application/pdf' ||
            attachment.filename.toLowerCase().endsWith('.pdf')),
      );
      const mainFileId = pdfIndex >= 0 ? keep[pdfIndex] : null;
      for (const attachment of keep) {
        // Читаем по одному вложению из временного файла в `workDir` без загрузки всех в RAM.
        const stream = attachment.filePath
          ? createReadStream(attachment.filePath)
          : Readable.from([attachment.content!]);
        await put(
          attachment === mainFileId ? 'main' : 'attachment',
          attachment.filename,
          attachment.mime,
          attachment.size,
          stream,
          attachment.contentId,
          attachment.inline,
        );
      }

      const letterId = randomUUID();
      const replyTarget = mail.parseIssue
        ? null
        : await this.threading.autoReplyTarget(mail.inReplyTo, mail.references);
      await this.txRunner.run(async (tx) => {
        await this.repo.create(tx, {
          id: letterId,
          typeId: type.id,
          workflowId: type.workflowId,
          stageId: initial.id,
          systemState: initial.systemState,
          direction: 'incoming',
          source: 'mail',
          createdBy: MAIL_SYSTEM_USER_ID,
          receivedAt: internalDate,
          subject: mail.subject,
          mailMessageId: mail.messageId,
          mailInReplyTo: mail.inReplyTo,
          mailReferences: mail.references,
          mailFromAddress: mail.fromAddress,
          mailFromName: mail.fromName,
          mailParseIssue: mail.parseIssue,
          mailStorageIncomplete: storageIncomplete,
          ...(receipt ? { receiptMethodId: receipt.id } : {}),
          attachments: { create: rows },
        });
        if (replyTarget) {
          await this.repo.linkReplyTo(tx, letterId, replyTarget.id, 'auto');
        }
        await onLastUid(tx, uid);
        const routing = this.audience ? await this.audience.registrarsRouting(tx) : {};
        await this.eventBus.emit(
          tx,
          CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
          {
            letterId,
            typeId: type.id,
            direction: 'incoming',
            source: 'mail',
            subject: mail.subject,
            // Inline-картинки подписей, исходник `.eml` и сырое HTML-тело не идут в OCR (#1264):
            // тело письма получит OCR через `body_pdf` после конвертации.
            fileIds: rows
              .filter((row) => !row.inline && row.role !== 'source' && row.role !== 'body')
              .map((row) => row.fileId)
              .slice(0, LETTER_LIMITS.mailFiles),
            ...routing,
          },
          { aggregateType: 'letter', aggregateId: letterId },
        );
      });
      // После коммита («Основной документ письма» #56): у письма с телом —
      // фоновая PDF-копия (кандидат основного документа). Best-effort: сбой
      // постановки не валит приём — backfill старта подберёт.
      if (rows.some((row) => row.role === 'body')) {
        await this.bodyPdf.enqueue(letterId);
      }
    } catch (error) {
      // Компенсация файлов (паттерн #55): транзакция не прошла — хранилище
      // без сирот; курсор НЕ двигаем — повтор в следующем цикле.
      await this.storage.remove(saved).catch(() => undefined);
      throw error;
    }
  }
}
