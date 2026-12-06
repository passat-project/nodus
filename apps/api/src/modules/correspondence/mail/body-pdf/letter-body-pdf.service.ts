import { Readable } from 'node:stream';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { CORRESPONDENCE_EVENTS, FILE_EVENTS } from '@nodus/contracts';

import { TransactionRunner } from '../../../../core/database/transaction-runner.js';
import { EventBus } from '../../../../core/events/event-bus.js';
import {
  DOCUMENT_CONVERTER,
  type DocumentConverter,
  type HtmlPdfAsset,
} from '../../../../core/ports/document-converter.port.js';
import {
  FILE_OBJECT_READER,
  type FileObjectReader,
} from '../../../../core/ports/file-object-reader.port.js';
import { FILE_STORAGE, type FileStorage } from '../../../../core/ports/file-storage.port.js';
import { LettersRepository } from '../../letters/letters.repository.js';
import { LetterAudienceService } from '../../events/letter-audience.service.js';
import type { LetterAttachmentRow } from '../../letters/letter-row.js';
import { MAIL_SYSTEM_USER_ID } from '../mail-letter-writer.js';
import { MailHtmlTooComplexError, plainHtml, printHtml } from './letter-body-pdf.html.js';

/** Имя файла PDF-копии тела (роль body_pdf, метка «Текст письма»). */
export const BODY_PDF_NAME = 'Текст письма.pdf';

/** Тело больше этого не конвертируется (кандидат недоступен — флаг):
 *  хранится файлом и в .eml; печать простыни бессмысленна. */
export const BODY_PDF_SOURCE_CAP_BYTES = 10 * 1024 * 1024;

/** Размер пачки при запросе метаданных body-файлов через порт `FileObjectReader`. */
const BACKLOG_REFS_BATCH_SIZE = 200;

/** Результат потокового чтения файла с ограничением размера. */
type ReadBoundedResult =
  { ok: true; buffer: Buffer } | { ok: false; reason: 'missing' | 'too_large' };

/** Результат подготовки HTML-тела к конвертации в PDF. */
type SourceHtmlResult =
  | { ok: true; html: string; assets: HtmlPdfAsset[] }
  | { ok: false; reason: 'too_large' | 'too_complex'; error: Error };

/** Суммарный потолок inline-картинок конвертации: сверх — картинки
 *  заменяются пустыми, текст письма остаётся полным. */
const BODY_PDF_ASSETS_CAP_BYTES = 10 * 1024 * 1024;

/** Прозрачный пиксель: заменяет cid-картинку, не попавшую в ассеты. */
const EMPTY_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/**
 * Строгий allow-list растровых MIME-типов для inline `cid:`-ассетов (#1264, M4):
 * исключает передачу `image/svg+xml`, `text/css`, `text/html` и др. активных файлов в Gotenberg.
 */
const ALLOWED_INLINE_IMAGE_EXT: ReadonlyMap<string, string> = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/jpg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/bmp', 'bmp'],
  ['image/avif', 'avif'],
  ['image/x-icon', 'ico'],
  ['image/vnd.microsoft.icon', 'ico'],
]);

/** Возвращает нормализованный растровый MIME и расширение по allow-list, либо `null` для запрещённых типов. */
function resolveAllowedInlineImage(mime: string): { mime: string; ext: string } | null {
  const normalized = mime.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const ext = ALLOWED_INLINE_IMAGE_EXT.get(normalized);
  return ext ? { mime: normalized, ext } : null;
}

/**
 * Заменяет все ссылки `cid:<id>` / `CID:<id>` (RFC 2392) за один O(N)-проход
 * по строке HTML с точной границей токена (без префиксной порчи и ReDoS).
 */
export function replaceCidReferences(html: string, replaces: ReadonlyMap<string, string>): string {
  if (replaces.size === 0) return html;
  return html.replace(/cid:([^"'\s)>]+)/gi, (full, id: string) => replaces.get(id) ?? full);
}

/**
 * PDF-копия тела письма («Основной документ письма» #56): фоновая конвертация
 * текста почты (HTML или plain) в PDF-кандидат основного документа — паттерн
 * СЭД «текст письма → простой документ». Живёт в очереди (BullMQ),
 * идемпотентна (роль body_pdf одна — частичный unique), отказ конвертера не
 * роняет письмо: после ретраев горит флаг `mailBodyPdfIssue`, текст читается
 * вкладкой и хранится в .eml. Главным документом копия становится де-факто
 * (маппер `bodyOf`), пока канцелярия не выбрала файл звёздочкой.
 */
@Injectable()
export class LetterBodyPdfService {
  constructor(
    private readonly repo: LettersRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(FILE_OBJECT_READER) private readonly files: FileObjectReader,
    @Inject(DOCUMENT_CONVERTER) private readonly converter: DocumentConverter,
    private readonly logger: PinoLogger,
    @Optional() private readonly audience?: LetterAudienceService,
  ) {
    this.logger.setContext(LetterBodyPdfService.name);
  }

  /** Признак доступности конвертера Gotenberg (воркер не запускается при `false`, #1264). */
  get isAvailable(): boolean {
    return this.converter.available;
  }

  /** Конвертация одного письма (воркер). 'skipped' — нечего делать (нет тела,
   *  копия есть, конвейер выключен); бросает — ретраи очереди. */
  async convert(letterId: string): Promise<'created' | 'skipped'> {
    if (!this.converter.available) return 'skipped';
    const letter = await this.repo.findDetailById(letterId);
    if (!letter || letter.deletedAt !== null || letter.mailParseIssue) return 'skipped';
    const attachments = await this.repo.attachments(letterId);
    if (attachments.some((a) => a.role === 'body_pdf')) {
      // Копия уже существует: если ранее успела загореться ложная плашка `mailBodyPdfIssue`,
      // гарантированно сбрасываем её под блокировкой письма.
      if (letter.mailBodyPdfIssue) {
        await this.txRunner.run(async (tx) => {
          await this.repo.lock(tx, letterId);
          await this.repo.update(tx, letterId, { mailBodyPdfIssue: false });
        });
      }
      return 'skipped';
    }
    const body = attachments.find((a) => a.role === 'body');
    if (!body) return 'skipped';

    const source = await this.sourceHtml(letterId, body, attachments);
    if (!source.ok) {
      // Тело > 10 МБ или аномально сложный HTML не исправятся на повторных попытках BullMQ —
      // сразу фиксируем флаг недоступности кандидата и завершаем джоб без ретраев.
      await this.markIssue(letterId, source.error);
      return 'skipped';
    }
    const bytes = await this.converter.htmlToPdf(source.html, source.assets);

    const { fileId } = await this.storage.save(
      {
        ownerId: MAIL_SYSTEM_USER_ID,
        name: BODY_PDF_NAME,
        mime: 'application/pdf',
        size: bytes.length,
        derivedFrom: body.fileId,
      },
      Readable.from([bytes]),
    );

    let created: boolean;
    try {
      created = await this.txRunner.run(async (tx) => {
        await this.repo.lock(tx, letterId);
        // После FOR UPDATE перечитываем актуальное состояние письма и вложений (#1264):
        // за время рендера (до 60 с) письмо могли удалить как спам, пометить конфиденциальным
        // или выбрать другой главный документ.
        const fresh = await this.repo.findDetailById(letterId, tx);
        if (!fresh || fresh.deletedAt !== null || fresh.mailParseIssue) {
          return false;
        }
        // Гонка постановок (приём + backfill): уникальная роль уже занята; попутно
        // сбрасываем возможную устаревшую плашку `mailBodyPdfIssue`.
        const raced = await this.repo.hasBodyPdf(tx, letterId);
        if (raced) {
          if (fresh.mailBodyPdfIssue) {
            await this.repo.update(tx, letterId, { mailBodyPdfIssue: false });
          }
          return false;
        }
        const freshAttachments = await this.repo.attachments(letterId, tx);
        const becomesMain = !freshAttachments.some((a) => a.role === 'main');
        const sortOrder = Math.max(0, ...freshAttachments.map((a) => a.sortOrder)) + 1;
        await this.repo.addBodyPdf(tx, letterId, { fileId, sortOrder });
        // Запрашиваем индексацию текста созданного `body_pdf` в `file-ocr` (I3/I9, #1246).
        // Конфиденциальные письма исключаются по ADR-0050 (#1264).
        if (!fresh.confidential) {
          await this.eventBus.emit(
            tx,
            FILE_EVENTS.OCR_REQUESTED,
            { fileId, sourceKind: 'letter' },
            { aggregateType: 'file', aggregateId: fileId },
          );
        }
        if (fresh.mailBodyPdfIssue) {
          await this.repo.update(tx, letterId, { mailBodyPdfIssue: false });
        }
        if (becomesMain) {
          // Считаем маршрутизацию по актуальному `fresh` под FOR UPDATE (защита от TOCTOU).
          const routing = this.audience ? await this.audience.routingFor(fresh, tx) : {};
          await this.eventBus.emit(
            tx,
            CORRESPONDENCE_EVENTS.LETTER_UPDATED,
            {
              letterId,
              changes: [{ field: 'mainDocument', from: null, to: BODY_PDF_NAME }],
              ...routing,
            },
            { aggregateType: 'letter', aggregateId: letterId },
          );
        }
        return true;
      });
    } catch (error) {
      // Транзакция не прошла — файл не должен остаться сиротой.
      await this.storage.remove([fileId]).catch(() => undefined);
      throw error;
    }
    if (!created) {
      await this.storage.remove([fileId]).catch(() => undefined);
      return 'skipped';
    }
    this.logger.info({ letterId, bytes: bytes.length }, 'PDF-копия тела готова');
    return 'created';
  }

  /** Ретраи исчерпаны — флаг «кандидат недоступен» (по образцу mailParseIssue):
   *  под `FOR UPDATE` сверяем наличие `body_pdf`, чтобы гонка с успешным рендером
   *  не зажигала ложную жёлтую плашку; если копия уже есть — сбрасываем флаг. */
  async markIssue(letterId: string, error: unknown): Promise<void> {
    let suppressed = false;
    await this.txRunner
      .run(async (tx) => {
        await this.repo.lock(tx, letterId);
        if (await this.repo.hasBodyPdf(tx, letterId)) {
          suppressed = true;
          await this.repo.update(tx, letterId, { mailBodyPdfIssue: false });
          return;
        }
        await this.repo.update(tx, letterId, { mailBodyPdfIssue: true });
      })
      .catch(() => undefined);
    if (!suppressed) {
      this.logger.warn({ letterId, err: error }, 'PDF-копия тела не создана');
    }
  }

  /** Backfill старта: письма с телом ≤ потолка без копии (размеры проверяются через порт `files`, I3). */
  async backlogLetterIds(): Promise<string[]> {
    const candidates = await this.repo.bodyPdfBacklog();
    if (candidates.length === 0) return [];
    const sizes = new Map<string, number>();
    for (let i = 0; i < candidates.length; i += BACKLOG_REFS_BATCH_SIZE) {
      const batchIds = candidates.slice(i, i + BACKLOG_REFS_BATCH_SIZE).map((c) => c.bodyFileId);
      const refs = await this.files.refs(batchIds);
      for (const ref of refs) sizes.set(ref.id, ref.size);
    }
    const eligible: string[] = [];
    for (const candidate of candidates) {
      const size = sizes.get(candidate.bodyFileId);
      if (size !== undefined && size > BODY_PDF_SOURCE_CAP_BYTES) {
        // Фиксируем `mailBodyPdfIssue = true` один раз, чтобы слишком крупные старые письма не застревали в `LIMIT 500` (#1269).
        await this.markIssue(candidate.letterId, new Error('Mail body exceeds PDF source cap'));
        continue;
      }
      eligible.push(candidate.letterId);
    }
    return eligible;
  }

  /** Печатный HTML тела: HTML-письмо с нейтрализованными фонами (копия —
   *  документ на белом листе) и подставленными растровыми cid-картинками; текст —
   *  читательской обёрткой. Возвращает `{ ok: false }`, если тело превышает
   *  `BODY_PDF_SOURCE_CAP_BYTES` или лимиты сложности AST (`MailHtmlTooComplexError`) —
   *  флаг пишет вызывающий `convert` без ретраев. */
  private async sourceHtml(
    letterId: string,
    body: LetterAttachmentRow,
    attachments: readonly LetterAttachmentRow[],
  ): Promise<SourceHtmlResult> {
    const refs = new Map((await this.files.refs([body.fileId])).map((f) => [f.id, f]));
    const bodyFile = refs.get(body.fileId);
    if (bodyFile && bodyFile.size > BODY_PDF_SOURCE_CAP_BYTES) {
      return {
        ok: false,
        reason: 'too_large',
        error: new Error(`Body exceeds ${BODY_PDF_SOURCE_CAP_BYTES} bytes for letter ${letterId}`),
      };
    }
    const bodyRead = await this.readAll(body.fileId, BODY_PDF_SOURCE_CAP_BYTES);
    if (!bodyRead.ok) {
      if (bodyRead.reason === 'too_large') {
        return {
          ok: false,
          reason: 'too_large',
          error: new Error(
            `Body exceeds ${BODY_PDF_SOURCE_CAP_BYTES} bytes for letter ${letterId}`,
          ),
        };
      }
      throw new Error(`Body missing for letter ${letterId}`);
    }
    const text = bodyRead.buffer.toString('utf8');
    const isHtml = (bodyFile?.mime ?? '').includes('html');
    if (!isHtml) {
      return { ok: true, html: plainHtml(text), assets: [] };
    }

    // cid-картинки → ассеты конвертера по строгому растровому MIME allow-list;
    // запрещённые типы (SVG/CSS/HTML) и превышение потолка заменяются пустым пикселем.
    const inline = attachments.filter((a) => a.inline && Boolean(a.contentId));
    const inlineRefs = new Map(
      (await this.files.refs(inline.map((a) => a.fileId))).map((f) => [f.id, f]),
    );
    const assets: HtmlPdfAsset[] = [];
    const replaces = new Map<string, string>();
    let assetsBytes = 0;
    for (const [index, attachment] of inline.entries()) {
      const file = inlineRefs.get(attachment.fileId);
      const cid = attachment.contentId!;
      const allowedImage = file ? resolveAllowedInlineImage(file.mime) : null;
      if (
        !file ||
        !allowedImage ||
        file.size > BODY_PDF_ASSETS_CAP_BYTES ||
        assetsBytes + file.size > BODY_PDF_ASSETS_CAP_BYTES
      ) {
        replaces.set(cid, EMPTY_IMAGE);
        continue;
      }
      const remainingCap = BODY_PDF_ASSETS_CAP_BYTES - assetsBytes;
      const assetRead = await this.readAll(attachment.fileId, remainingCap);
      if (!assetRead.ok) {
        replaces.set(cid, EMPTY_IMAGE);
        continue;
      }
      assetsBytes += assetRead.buffer.length;
      const name = `img-${index}.${allowedImage.ext}`;
      replaces.set(cid, name);
      assets.push({ name, mime: allowedImage.mime, bytes: assetRead.buffer });
    }
    const html = replaceCidReferences(text, replaces);
    try {
      return { ok: true, html: printHtml(html), assets };
    } catch (error) {
      if (error instanceof MailHtmlTooComplexError) {
        return { ok: false, reason: 'too_complex', error };
      }
      throw error;
    }
  }

  /**
   * Читает поток файла с жёстким инкрементальным лимитом байт (#1264):
   * при превышении `maxBytes` немедленно обрывает поток без буферизации в RAM;
   * в любом случае закрывает поток в `finally`. Различает отсутствие объекта
   * (`missing`, ретраится очередью) и превышение лимита (`too_large`, не ретраится).
   */
  private async readAll(fileId: string, maxBytes: number): Promise<ReadBoundedResult> {
    const content = await this.storage.get(fileId);
    if (!content) return { ok: false, reason: 'missing' };
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const raw of content.stream) {
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
        total += chunk.length;
        if (total > maxBytes) {
          content.stream.destroy();
          return { ok: false, reason: 'too_large' };
        }
        chunks.push(chunk);
      }
      return { ok: true, buffer: Buffer.concat(chunks, total) };
    } finally {
      if (!content.stream.destroyed) {
        content.stream.destroy();
      }
    }
  }
}
