import { Controller, Get, Optional, Param, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { OutgoingHttpHeaders } from 'node:http';
import { z } from 'zod';
import {
  attachmentPreviewKind,
  ErrorCode,
  isPdfDerivativeCandidate,
  type AuthUser,
  type FileViewResponse,
} from '@nodus/contracts';

import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import { contentResourceId } from '../../core/crypto/content-resource.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { Public } from '../../core/decorators/public.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { FilesRepository } from './files.repository.js';
import { DerivativesRepository } from './derivatives/derivatives.repository.js';
import { OfficeSessionService } from './office/office-session.service.js';
import { MinioStorageDriver } from './storage/minio-storage.driver.js';
import { decideContentRange } from './content-range.js';
import {
  MAX_NORMALIZE_BYTES,
  needsTextNormalization,
  normalizeTextForOffice,
} from './office/text-normalizer.js';
import { safeContentType } from './safe-content-type.js';
import { safeFileName } from '../../core/http/safe-file-name.js';

const contentQuerySchema = z.object({
  exp: z.coerce.number().int().positive(),
  sig: z.string().regex(/^[0-9a-f]{64}$/),
  /** Конкретная версия (история просмотрщика, #138); без v — текущая. */
  v: z.coerce.number().int().min(1).optional(),
  /** Контекст движка ONLYOFFICE: txt/csv/tsv отдаются UTF-8+BOM (DS сам не
   * детектит кодировку — диалог выбора висит невидимым, репро 29.09). */
  office: z.literal('1').optional(),
});

const derivativeQuerySchema = z.object({
  exp: z.coerce.number().int().positive(),
  sig: z.string().regex(/^[0-9a-f]{64}$/),
});

/**
 * CSP-песочница пользовательского контента (#1005, security-ревью): прямая
 * навигация по подписной ссылке не исполняет активный контент на origin
 * портала (там refresh-cookie), даже если sniffing когда-нибудь обойдут.
 */
const USER_CONTENT_CSP = "default-src 'none'; sandbox";

/**
 * Отдача файлов (`/api/v1/files`): контент по HMAC-подписи (ADR-0013).
 * `@Public`: ссылку открывают <img>/«скачать»/новая вкладка — Authorization-
 * заголовка нет; подпись = виза, выданная при формировании DTO вложения
 * (лента сообщений уже проверила членство в беседе). Заражённые (scan_status
 * = infected) не отдаются с первого дня — 410 FILE_QUARANTINED. Версии
 * неизменяемы (ключ = f(id, version)) — ETag даёт честный 304.
 */
@ApiTags('files')
@Controller('files')
export class FilesController {
  /** Одновременные нормализации текста: каждая держит ~25–30 МБ (буфер,
   *  конкатенация, JS-строка). Потолок одного запроса — 5 МиБ (#1007);
   *  потолок процесса — этот счётчик, как у извлечения текста (#922). */
  private static readonly MAX_CONCURRENT_NORMALIZE = 4;
  private normalizing = 0;

  constructor(
    private readonly repository: FilesRepository,
    private readonly derivatives: DerivativesRepository,
    private readonly driver: MinioStorageDriver,
    private readonly signedUrls: SignedUrlService,
    @Optional() private readonly officeSession?: OfficeSessionService,
  ) {}

  /**
   * Авторизованная выдача метаданных и подписанных ссылок для открытия файла
   * во встроенном просмотрщике (например, из вкладки «Файлы» единого поиска, #1833).
   * Права проверяются строго через `OfficeSessionService.resolveAccess` (404 чужому).
   */
  @Get(':id/view')
  @ApiOperation({
    summary: 'Метаданные и подписанные ссылки для просмотра файла (с проверкой прав доступа)',
  })
  @ApiErrors(401, 404, 410)
  async view(
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
    @GetUser() user: AuthUser,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<FileViewResponse> {
    if (!this.officeSession) {
      throw DomainException.notFound('File not found');
    }
    const { file } = await this.officeSession.resolveAccess(id, user.id);
    if (file.scanStatus === 'infected') {
      throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
    }
    const previewKind = attachmentPreviewKind(file.name, file.mime);
    let pdfUrl: string | null = null;
    if (previewKind === 'office' && isPdfDerivativeCandidate(file.name)) {
      const pdfDerivative = await this.derivatives.find(file.id, file.version, 'pdf');
      if (pdfDerivative?.status === 'ready') {
        pdfUrl = this.signedUrls.fileDerivativeUrl(file.id, 'pdf');
      }
    }
    reply.header('Cache-Control', 'no-store');
    return {
      id: file.id,
      name: file.name,
      mime: file.mime,
      size: Number(file.size),
      url: this.signedUrls.fileContentUrl(file.id),
      previewKind,
      ...(pdfUrl ? { pdfUrl } : {}),
    };
  }

  @Public()
  @Get(':id/content')
  @ApiOperation({
    summary:
      'Контент файла по подписанной ссылке (inline для изображений/видео, Range/206 для перемотки медиа)',
  })
  @ApiErrors(401, 404, 410, 413, 416, 429)
  async content(
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
    @Query({
      schema: contentQuerySchema,
      pipes: [new ZodValidationPipe(contentQuerySchema)],
    })
    query: z.infer<typeof contentQuerySchema>,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    // Ресурс подписи включает версию и флаг office (#1007): обычная ссылка
    // не даёт вызвать нормализацию, а ссылка на v2 не открывает v3.
    const resourceId = contentResourceId(id, {
      version: query.v,
      office: query.office === '1',
    });
    if (!this.signedUrls.verify(resourceId, query.exp, query.sig)) {
      throw DomainException.unauthenticated('File link is invalid or expired');
    }
    const file = await this.repository.findById(id);
    if (!file) {
      throw DomainException.notFound('File not found');
    }
    if (file.scanStatus === 'infected') {
      throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
    }

    // Текущая версия — по указателю file_objects.key; запрошенная — из истории.
    let key = file.key;
    let version = file.version;
    let size = file.size;
    if (query.v && query.v !== file.version) {
      const row = await this.repository.findVersion(file.id, query.v);
      if (!row) throw DomainException.notFound('File version not found');
      key = row.key;
      version = row.version;
      size = row.size;
    }

    const etag = `"${file.id}-v${version}"`;
    // 304 — только для запросов БЕЗ Range (#1005): медиаэлемент приходит с
    // диапазоном и ждёт 206 или полный файл; «возьми из кэша» на Range-запрос
    // отдаёт клиенту решение по частичному кэшу.
    if (!request.headers.range && request.headers['if-none-match'] === etag) {
      void reply.status(304).send();
      return;
    }

    // Контекст DS: текстовые форматы нормализуются (UTF-8+BOM) буфером —
    // размер тела меняется, отдаём посчитанный. HEAD не буферизуем: DS его
    // не шлёт, а HEAD-запрос с валидной office-ссылкой зря собирал бы файл
    // в память (#1007).
    if (query.office && request.method !== 'HEAD' && needsTextNormalization(file.name, size)) {
      // Агрегатный потолок памяти (#1007, security-ревью): сама ссылка живёт
      // до ~25 ч, поэтому легитимный держатель мог бы реплеить её параллельно.
      if (this.normalizing >= FilesController.MAX_CONCURRENT_NORMALIZE) {
        throw new DomainException(
          ErrorCode.RATE_LIMITED,
          'Too many concurrent text normalizations',
          { max: FilesController.MAX_CONCURRENT_NORMALIZE },
          429,
        );
      }
      this.normalizing += 1;
      try {
        const chunks: Buffer[] = [];
        let total = 0;
        const stream = await this.driver.get(key);
        for await (const chunk of stream) {
          const bytes = chunk as Buffer;
          total += bytes.length;
          // Независимый потолок чтения (#1007): в БД size ≤ 5 МиБ, но если
          // метаданные разойдутся с объектом — не читаем больше лимита.
          if (total > MAX_NORMALIZE_BYTES) {
            stream.destroy();
            throw new DomainException(
              ErrorCode.FILE_OFFICE_TOO_LARGE,
              'File is too large for text normalization',
              { maxBytes: MAX_NORMALIZE_BYTES, size: total },
              413,
            );
          }
          chunks.push(bytes);
        }
        const body = normalizeTextForOffice(Buffer.concat(chunks));
        void reply
          .header('Content-Type', 'text/plain; charset=utf-8')
          .header('Content-Length', body.length)
          .header(
            'Content-Disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(safeFileName(file.name))}`,
          )
          .header('X-Content-Type-Options', 'nosniff')
          .header('ETag', etag)
          .send(body);
      } finally {
        this.normalizing -= 1;
      }
      return;
    }

    // Перемотка видео (#1005): браузер запрашивает байтовый диапазон и
    // считает поток seekable только после 206 + Content-Range. If-Range:
    // срез применяем, только если клиент кэшировал ЭТУ версию, иначе отдаём
    // файл целиком — склейка срезов разных версий даёт битый ролик.
    const ifRange = request.headers['if-range'];
    const rangeDecision = decideContentRange(
      ifRange === undefined || ifRange === etag ? request.headers.range : undefined,
      size,
    );
    if (rangeDecision.kind === 'unsatisfiable') {
      // 416 обязан нести полный размер ресурса (RFC 9110 §15.5.17).
      void reply.header('Content-Range', `bytes */${size}`);
      throw new DomainException(
        ErrorCode.FILE_RANGE_NOT_SATISFIABLE,
        'Requested range is not satisfiable',
        { size },
      );
    }
    const range = rangeDecision.kind === 'partial' ? rangeDecision.range : undefined;
    // Заголовки собираем ДО открытия потока: битое имя (одиночный суррогат)
    // или mime, который Fastify отвергнет, не должны оставить соединение
    // к хранилищу открытым (security-ревью #1005).
    // Inline — ТОЛЬКО whitelist неисполняемых форматов: mime приходит от
    // клиента и не валидируется, а SVG (и пр. активный контент) в «новой
    // вкладке» исполняет скрипты на origin портала → refresh-cookie жертвы
    // (валидация #57: stored XSS). Изображения и видео-контейнеры (стикеры
    // #143, кинозал #787, перемотка #1005) — inline; остальное — attachment;
    // на всё — nosniff + CSP-песочница пользовательского контента.
    const INLINE_MIME = new Set([
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'image/avif',
      'image/bmp',
      'video/webm',
      'video/mp4',
      'video/quicktime',
      'video/ogg',
      'video/x-matroska',
      'video/mpeg',
      'video/x-msvideo',
      'video/3gpp',
      // Голосовые сообщения и аудиовложения (#1172): inline + nosniff + Range/206
      // для мгновенного воспроизведения и перемотки в браузере и WebView2.
      'audio/webm',
      'audio/ogg',
      'audio/mp4',
      'audio/mpeg',
      'audio/wav',
      'audio/aac',
      'audio/x-m4a',
    ]);
    // Базовый MIME без параметров (`audio/webm;codecs=opus` → `audio/webm`).
    const baseMime = file.mime.split(';')[0]?.trim().toLowerCase() ?? '';
    const disposition = INLINE_MIME.has(baseMime) ? 'inline' : 'attachment';
    const headers: Record<string, string | number> = {
      // mime клиентский: управляющие символы не должны уронить заголовок.
      'Content-Type': safeContentType(file.mime),
      // Длина — тела ответа: у 206 это срез, у 200 — весь файл.
      'Content-Length': range ? range.end - range.start + 1 : size,
      'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(safeFileName(file.name))}`,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': USER_CONTENT_CSP,
      'Cache-Control': 'private, max-age=3600',
      ETag: etag,
    };
    if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
    // HEAD: тело не нужно — поток из хранилища не открываем вовсе. Заголовки
    // пишем напрямую: `reply.send()` без тела обнулил бы Content-Length,
    // а HEAD обязан повторять заголовки GET (RFC 9110 §9.3.2). `writeHead`
    // ДО `hijack()`: негодный заголовок должен уйти конвертом ошибки, а не
    // оставить запрос без ответа (security-ревью #1005). Заголовки глобальных
    // хуков (CORS/HSTS в будущем) сохраняем через reply.getHeaders(); хуки
    // обязаны ставить их через reply.header(), а НЕ reply.raw.setHeader —
    // иначе HEAD файлов молча выпадет из политики.
    if (request.method === 'HEAD') {
      // Заголовки глобальных хуков (CORS/HSTS в будущем) сохраняем: getHeaders
      // типизирован Record<HttpHeader> — для writeHead приводим к Node-типу.
      const rawHeaders = { ...reply.getHeaders(), ...headers } as OutgoingHttpHeaders;
      reply.raw.writeHead(range ? 206 : 200, rawHeaders);
      reply.hijack();
      reply.raw.end();
      return;
    }
    // Поток открываем ПОСЛЕ сборки заголовков: сбой хранилища уходит в единый
    // конверт ошибки без медиа-заголовков (`inline`, кеш, ETag) на ответе
    // (security-ревью #1005). Бросок на выставлении заголовков (негодный
    // mime/имя) не должен оставить соединение с хранилищем открытым.
    const stream = await this.driver.get(key, range);
    try {
      void reply
        .status(range ? 206 : 200)
        .headers(headers)
        .send(stream);
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }

  /**
   * Производная файла (конвейер #139): PDF-копия офисного документа для
   * fallback-просмотра. Подпись = visa, выданная в DTO (тот же механизм,
   * что content); ссылка детерминирована (fileId, kind) — неготовая
   * производная честно отвечает 404 (фронт уходит в карточку скачивания).
   * Заражённые оригиналы не отдаются (410, карантин).
   */
  @Public()
  @Get(':id/derivative/:kind')
  @ApiOperation({ summary: 'Производная файла по подписанной ссылке (pdf-копия)' })
  async derivative(
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
    @Param('kind', new ZodValidationPipe(z.enum(['pdf']))) kind: 'pdf',
    @Query({
      schema: derivativeQuerySchema,
      pipes: [new ZodValidationPipe(derivativeQuerySchema)],
    })
    query: z.infer<typeof derivativeQuerySchema>,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (!this.signedUrls.verify(`${id}:deriv:${kind}`, query.exp, query.sig)) {
      throw DomainException.unauthenticated('File link is invalid or expired');
    }
    const file = await this.repository.findById(id);
    if (!file) throw DomainException.notFound('File not found');
    if (file.scanStatus === 'infected') {
      throw new DomainException(ErrorCode.FILE_QUARANTINED, 'File is quarantined', undefined, 410);
    }
    const derivative = await this.derivatives.find(id, file.version, kind);
    if (derivative?.status !== 'ready' || !derivative.key) {
      throw DomainException.notFound('File derivative is not ready');
    }
    const etag = `"${id}-v${file.version}-deriv-${kind}"`;
    // Честный 304 Not Modified (#1431): не гоняем готовый PDF повторно из MinIO при совпадении ETag.
    if (request.headers['if-none-match'] === etag) {
      void reply.status(304).send();
      return;
    }
    // Заголовки (и кодирование имени) — до открытия потока, как в content:
    // бросок не оставляет соединение с хранилищем открытым (security-ревью
    // #1005). CSP-песочницу на производную НЕ ставим: PDF забирается pdf.js
    // как подресурс (CSP к нему не применяется), а при прямой навигации
    // `sandbox` может отключить встроенный просмотрщик Chrome; `nosniff` +
    // `application/pdf` уже не дают исполнить содержимое как HTML.
    const headers: Record<string, string | number> = {
      // Производная — всегда PDF (`kind` — z.enum(['pdf'])): константа, а не
      // mime из БД. При ручном/миграционном рассинхроне данных прямая
      // навигация не отдаст содержимое как HTML на origin портала
      // (security-ревью #1005).
      'Content-Type': 'application/pdf',
      'Content-Length': derivative.size,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(safeFileName(`${file.name}.pdf`))}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
      ETag: etag,
    };
    const stream = await this.driver.get(derivative.key);
    try {
      void reply.headers(headers).send(stream);
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }
}
