import { createWriteStream, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';

import { Injectable } from '@nestjs/common';
import { MailParser } from 'mailparser';

import { LETTER_LIMITS } from '@nodus/contracts';

import {
  DEFAULT_MAX_ATTACHMENTS,
  MAX_MAIL_BODY_CHARS,
  addressOf,
  appendBounded,
  computeMailParseTimeoutMs,
  messageIdOf,
  referencesOf,
  waitForStreamsClosed,
} from './mail-parser.helpers.js';

export { MAX_MAIL_BODY_CHARS, computeMailParseTimeoutMs };

/** Разобранное вложение: имя декодировано (кириллица корректна — libmime
 *  внутри mailparser), contentId — без угловых скобок, inline — картинка
 *  HTML-тела (related/Content-Disposition). При переданном `workDir` байты
 *  лежат во временном файле `filePath`, а `content === null` (без удержания в RAM). */
export interface ParsedMailAttachment {
  filename: string;
  mime: string;
  contentId: string | null;
  inline: boolean;
  /** Фактический размер декодированного вложения в байтах. */
  size: number;
  /** Путь ко временному файлу вложения внутри `workDir` (или `null` в in-memory режиме). */
  filePath: string | null;
  /** Байты в RAM (заполняется только без `workDir`, например в unit-тестах). */
  content: Buffer | null;
}

/** Параметры разбора исходника письма. */
export interface MailParseOptions {
  /** Явный потолок времени разбора (мс); перекрывает расчёт по `emlSizeBytes`. */
  timeoutMs?: number;
  /** Размер `.eml` в байтах для линейного масштабирования таймаута (30–300 с). */
  emlSizeBytes?: number;
  /** Рабочий каталог для потокового спулинга вложений на диск (очищает вызывающий). */
  workDir?: string;
  /** Максимум сохраняемых вложений (по умолчанию 200); сверх — поток сливается без записи на диск. */
  maxAttachments?: number;
}

export interface ParsedMail {
  messageId: string | null;
  inReplyTo: string | null;
  /** References от старых к новым (как в письме); кап — сервис. */
  references: string[];
  fromAddress: string | null;
  fromName: string | null;
  subject: string | null;
  /** Тело в нормализованном UTF-8 (html приоритет при показе). */
  html: string | null;
  text: string | null;
  attachments: ParsedMailAttachment[];
  /** true, если письмо содержало больше вложений, чем `maxAttachments` (лишние слиты без записи). */
  attachmentsTruncated: boolean;
  /** Разбор не дошёл до конца — реквизиты и файлы неполные (анти-яд). */
  parseIssue: boolean;
}

export interface ParseOutcome {
  /** true — дубль по Message-ID: обработка остановлена до вложений. */
  skipped: boolean;
  mail: ParsedMail | null;
}

/**
 * Разбор исходника письма (#56, Р3): событийный MailParser — заголовки
 * приходят РАНЬШЕ стримов вложений, поэтому дедуп по Message-ID (хук
 * `onHeaders`) срабатывает до того, как что-либо записано в хранилище.
 * Кодировки (windows-1251, koi8-r) декодируются в UTF-8 самим mailparser.
 * При переданном `workDir` вложения потоково спулятся во временные файлы на
 * диск (без накопления всех вложений в RAM и `Buffer.concat` × 2).
 */
@Injectable()
export class MailParserService {
  parse(
    raw: Readable,
    onHeaders: (messageId: string | null) => Promise<boolean>,
    optionsOrTimeout?: number | MailParseOptions,
  ): Promise<ParseOutcome> {
    const opts: MailParseOptions =
      typeof optionsOrTimeout === 'number'
        ? { timeoutMs: optionsOrTimeout }
        : (optionsOrTimeout ?? {});
    const timeoutMs = opts.timeoutMs ?? computeMailParseTimeoutMs(opts.emlSizeBytes);
    const workDir = opts.workDir;
    const maxAttachments = opts.maxAttachments ?? DEFAULT_MAX_ATTACHMENTS;

    return new Promise((resolve, reject) => {
      // Отключаем лишнюю генерацию textAsHtml, linkify-it и замену cid-ссылок внутри mailparser;
      // ограничиваем размер HTML-конвертации потолком MAX_MAIL_BODY_CHARS.
      const parser = new MailParser({
        skipTextToHtml: true,
        skipTextLinks: true,
        skipImageLinks: true,
        maxHtmlLengthToParse: MAX_MAIL_BODY_CHARS,
      });
      const mail: ParsedMail = {
        messageId: null,
        inReplyTo: null,
        references: [],
        fromAddress: null,
        fromName: null,
        subject: null,
        html: null,
        text: null,
        attachments: [],
        attachmentsTruncated: false,
        parseIssue: false,
      };
      let html = '';
      let text = '';
      let settled = false;
      let headersSeen = false;
      /** Счётчик временных файлов вложений внутри `workDir`. */
      let attachmentSeq = 0;
      /** Счётчик принятых вложений для контроля потолка `maxAttachments`. */
      let acceptedAttachments = 0;
      /** Открытые потоки записи вложений — принудительно закрываются при обрыве/таймауте. */
      const activeStreams = new Set<WriteStream>();

      // Гейт дедупа: 'end' короткого письма обгоняет async-проверку по базе
      // (всё сообщение уже в буфере парсера, пауза источника не помогает) —
      // поэтому завершение разбора ЖДЁТ решения по заголовкам.
      let resolveDecision!: (continueParsing: boolean) => void;
      const decided = new Promise<boolean>((resolveDec) => {
        resolveDecision = resolveDec;
      });

      const settleWithCleanup = (done: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const toWait: (Readable | WriteStream)[] = [...activeStreams, raw];
        for (const stream of activeStreams) {
          if (!stream.destroyed) stream.destroy();
        }
        activeStreams.clear();
        if (!raw.destroyed && !raw.closed) raw.destroy();
        void waitForStreamsClosed(toWait).then(done);
      };

      const finish = (outcome: ParseOutcome): void => settleWithCleanup(() => resolve(outcome));
      const fail = (error: unknown): void => settleWithCleanup(() => reject(error));

      // Общий таймаут одного письма: битый вход не держит разбор вечно.
      const timer = setTimeout(() => {
        mail.parseIssue = true;
        parser.destroy();
        finish({ skipped: false, mail });
      }, timeoutMs);

      parser.on('headers', (headers) => {
        headersSeen = true;
        // Приостанавливаем чтение исходного потока, пока проверяем дедуп Message-ID.
        raw.pause();
        mail.messageId = messageIdOf(headers.get('message-id'));
        mail.inReplyTo = messageIdOf(headers.get('in-reply-to'));
        mail.references = referencesOf(headers.get('references'));
        const from = addressOf(headers.get('from'));
        mail.fromAddress = from.address;
        mail.fromName = from.name;
        const subject = headers.get('subject');
        mail.subject =
          typeof subject === 'string' && subject.trim()
            ? subject.trim().slice(0, LETTER_LIMITS.subject)
            : null;
        onHeaders(mail.messageId)
          .then((continueParsing) => {
            resolveDecision(continueParsing);
            if (!continueParsing) {
              // Дубль: рвём и парсер, и исходный стрим — вложения не читаем.
              parser.destroy();
              finish({ skipped: true, mail: null });
              return;
            }
            if (!settled) raw.resume();
          })
          .catch((error: unknown) => {
            // Сбой проверки Message-ID (например недоступность БД) нельзя глотать —
            // иначе письмо задублируется; прерываем разбор и пробрасываем ошибку наверх.
            resolveDecision(false);
            parser.destroy();
            fail(error);
          });
      });

      parser.on('data', (data) => {
        if (settled) {
          if (data.type === 'attachment') {
            data.content?.resume();
            data.release?.();
          }
          return;
        }
        if (data.type === 'text') {
          if (typeof data.html === 'string') {
            const next = appendBounded(html, data.html, MAX_MAIL_BODY_CHARS);
            html = next.value;
            if (next.truncated) mail.parseIssue = true;
          }
          if (typeof data.text === 'string') {
            const next = appendBounded(text, data.text, MAX_MAIL_BODY_CHARS);
            text = next.value;
            if (next.truncated) mail.parseIssue = true;
          }
          return;
        }
        if (data.type !== 'attachment') return;

        let released = false;
        const releaseOnce = (): void => {
          if (released) return;
          released = true;
          // release() обязателен — без него парсер не переходит к следующей части.
          data.release?.();
        };

        // Сверх лимита `maxAttachments` не создаём временные файлы на диске — сливаем поток.
        if (acceptedAttachments >= maxAttachments) {
          mail.attachmentsTruncated = true;
          if (data.content.readableEnded || data.content.destroyed) {
            releaseOnce();
            return;
          }
          data.content.once('end', releaseOnce);
          data.content.once('close', releaseOnce);
          data.content.once('error', () => {
            mail.parseIssue = true;
            releaseOnce();
          });
          data.content.resume();
          return;
        }
        acceptedAttachments += 1;

        const cleanedCid = data.cid?.trim().replace(/^<|>$/g, '').trim();
        const meta = {
          filename: data.filename || 'файл',
          mime: (data.contentType || 'application/octet-stream').split(';')[0]!.trim(),
          contentId: cleanedCid || null,
          inline: data.related || data.contentDisposition === 'inline',
        };

        if (workDir) {
          const filePath = join(workDir, `att-${attachmentSeq++}.bin`);
          const out = createWriteStream(filePath, { flags: 'wx' });
          activeStreams.add(out);
          let size = 0;
          let contentEnded = false;
          let finished = false;
          let failed = false;

          const abortAttachment = (): void => {
            if (failed) return;
            failed = true;
            mail.parseIssue = true;
            if (!out.destroyed && !out.closed) out.destroy();
            // Снимаем backpressure-паузу с потока вложения, иначе mailparser зависнет до таймаута.
            if (!data.content.destroyed) data.content.resume();
            if (out.closed) {
              activeStreams.delete(out);
              releaseOnce();
            }
          };

          data.content.on('data', (chunk: Buffer) => {
            if (failed || settled) return;
            size += chunk.length;
            if (!out.write(chunk)) data.content.pause();
          });
          out.on('drain', () => {
            if (!failed && !settled) data.content.resume();
          });
          data.content.on('end', () => {
            contentEnded = true;
            if (!failed) out.end();
          });
          data.content.once('close', () => {
            if (!contentEnded && !failed) abortAttachment();
          });
          data.content.on('error', abortAttachment);
          out.on('error', abortAttachment);
          out.on('finish', () => {
            finished = true;
          });
          // Освобождаем парсер только после 'close' (дескриптор гарантированно закрыт на Windows/Linux).
          out.on('close', () => {
            activeStreams.delete(out);
            if (finished && !failed && !settled) {
              mail.attachments.push({ ...meta, size, filePath, content: null });
            }
            releaseOnce();
          });
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;
        data.content.on('data', (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);
        });
        data.content.on('error', () => {
          mail.parseIssue = true;
          releaseOnce();
        });
        data.content.on('end', () => {
          mail.attachments.push({
            ...meta,
            size,
            filePath: null,
            content: Buffer.concat(chunks, size),
          });
          releaseOnce();
        });
      });

      const finishOnParseError = (): void => {
        // Битое письмо не блокирует очередь: отдаём то, что успело разобраться.
        mail.parseIssue = true;
        if (!headersSeen) {
          // Заголовки не пришли — ждать решение дедупа не на чем.
          finish({ skipped: false, mail });
          return;
        }
        // Заголовки уже есть: не обходим проверку Message-ID дубля-письма.
        void decided.then((continueParsing) => {
          if (continueParsing) finish({ skipped: false, mail });
        });
      };

      parser.on('error', finishOnParseError);

      parser.on('end', () => {
        if (!headersSeen) {
          // 0-байтное или битое письмо без заголовков: `headers` не придёт, завершаем сразу.
          mail.parseIssue = true;
          mail.html = html.length > 0 ? html : null;
          mail.text = text.length > 0 ? text : null;
          finish({ skipped: false, mail });
          return;
        }
        void decided.then((continueParsing) => {
          if (!continueParsing) return;
          mail.html = html.length > 0 ? html : null;
          mail.text = text.length > 0 ? text : null;
          finish({ skipped: false, mail });
        });
      });

      raw.on('error', () => {
        parser.destroy();
        finishOnParseError();
      });

      raw.pipe(parser);
    });
  }
}
