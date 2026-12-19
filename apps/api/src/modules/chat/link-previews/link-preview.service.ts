import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { preview as linkpeekPreview, LinkpeekError } from 'linkpeek';
import { Readable } from 'node:stream';
import sharp from 'sharp';

import { CHAT_EVENTS } from '@nodus/contracts';

import { EventBus } from '../../../core/events/event-bus.js';
import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import { FILE_STORAGE, type FileStorage } from '../../../core/ports/file-storage.port.js';
import { LinkPreviewRateLimiter } from './link-preview.rate-limiter.js';
import { ssrfGuardedFetch } from './safe-fetch.js';
import {
  assertFetchableUrl,
  clampField,
  FIELD_LIMITS,
  IMAGE_MAX_BYTES,
  PREVIEW_USER_AGENT,
  SsrfBlockedError,
} from './link-preview.guards.js';
import { LinkPreviewRepository } from './link-preview.repository.js';
import { isSelfDomain, normalizeUrl, urlDomain } from './url-normalize.js';
import { LinkPreviewQueue, type LinkPreviewJob } from './link-preview.queue.js';

/** DTO превью в сообщении (клиентский снимок; schema — contracts). */
export interface LinkPreviewDto {
  status: 'pending' | 'ready' | 'failed' | 'blocked';
  title: string | null;
  description: string | null;
  siteName: string | null;
  imageUrl: string | null;
}

/** Контекст для ленивого допрогрева отсутствующего или просроченного превью (#1675). */
export interface LinkPreviewWarmupTarget {
  conversationId: string;
  messageId: string;
  rawUrl: string;
  authorId: string;
}

/** Интервал между повторными ленивыми постановками одного URL за жизнь процесса (1 час). */
const WARMUP_COOLDOWN_MS = 3600 * 1000;
/** Ограничение памяти карты прогретых URL (защита от утечки при долгой работе процесса). */
const WARMUP_MAX_ENTRIES = 5000;
/** Максимум фоновых warmup-задач за один запрос чтения (защита от залпа в Redis). */
const WARMUP_MAX_PER_CALL = 10;

/** Self-домены портала (карточка без фетча, спека #212): прод-домен;
 *  dev/песочница добавляет свои через LINK_PREVIEW_SELF_HOSTS. localhost
 *  НЕ входит — по спеке SSRF-прогона блокируется (ссылки на локальные
 *  dev-порты получают заглушку через blocked-ветку). */
const SELF_HOSTS = (process.env.LINK_PREVIEW_SELF_HOSTS ?? 'nodus.by')
  .split(',')
  .map((host) => host.trim().toLowerCase())
  .filter(Boolean);

/**
 * Конвейер превью ссылок (#212, ADR-0018): воркер-логика (наши SSRF-гварды
 * + linkpeek + og:image-дериват в SILO) и обогащение DTO чтения. Асинхронно:
 * сообщение летит мгновенно, карточка дозревает фоном → WS
 * chat.link_preview_ready в комнату беседы (gateway-роутинг по
 * conversationId). Главный режим отказа — заглушка из домена (I11).
 */
@Injectable()
export class LinkPreviewService {
  /** Память недавно поставленных на ленивый допрогрев URL (нормализованный URL → время мс). */
  private readonly warmedAt = new Map<string, number>();

  constructor(
    private readonly repo: LinkPreviewRepository,
    private readonly eventBus: EventBus,
    private readonly txRunner: TransactionRunner,
    private readonly signedUrls: SignedUrlService,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly rateLimiter: LinkPreviewRateLimiter,
    private readonly logger: PinoLogger,
    @Optional() private readonly queue?: LinkPreviewQueue,
  ) {
    this.logger.setContext(LinkPreviewService.name);
  }

  /** Обогащение чтения с поддержкой stale-while-revalidate и ленивого допрогрева (#1675):
   *  - уже готовые `ready`-превью отдаются даже после истечения 24ч TTL (не исчезают);
   *  - отсутствующие и просроченные URL при передаче `warmupTargets` один раз за час
   *    ставятся в `LinkPreviewQueue` (готовность доезжает по WS `chat.link_preview_ready`);
   *  - `blocked` и свежие строки в очередь повторно не ставятся. */
  async previewsForUrls(
    urls: string[],
    warmupTargets?: LinkPreviewWarmupTarget[],
  ): Promise<Map<string, LinkPreviewDto>> {
    const normalized = [...new Set(urls.map(normalizeUrl).filter(Boolean) as string[])];
    const cached = await this.repo.findForDisplay(normalized);
    const out = new Map<string, LinkPreviewDto>();
    for (const url of normalized) {
      const row = cached.get(url);
      out.set(
        url,
        row
          ? this.toDto(row)
          : {
              status: 'pending',
              title: null,
              description: null,
              siteName: urlDomain(url),
              imageUrl: null,
            },
      );
    }
    if (warmupTargets && warmupTargets.length > 0 && this.queue) {
      this.enqueueWarmup(warmupTargets, cached);
    }
    return out;
  }

  /** Ставит на фоновый допрогрев только отсутствующие или просроченные (не `blocked`) URL. */
  private enqueueWarmup(
    targets: LinkPreviewWarmupTarget[],
    cached: Map<string, { status: string; isExpired?: boolean }>,
  ): void {
    const queue = this.queue;
    if (!queue) return;
    const now = Date.now();
    let enqueued = 0;
    for (const target of targets) {
      if (enqueued >= WARMUP_MAX_PER_CALL) break;
      const normalizedUrl = normalizeUrl(target.rawUrl);
      if (!normalizedUrl) continue;
      const row = cached.get(normalizedUrl);
      if (row && (row.status === 'blocked' || !row.isExpired)) continue;
      const lastWarmed = this.warmedAt.get(normalizedUrl);
      if (lastWarmed !== undefined && now - lastWarmed < WARMUP_COOLDOWN_MS) continue;
      // Вытесняем самый старый ключ вместо полного сброса карты (сохраняем cooldown соседей).
      if (this.warmedAt.size >= WARMUP_MAX_ENTRIES) {
        const oldestKey = this.warmedAt.keys().next().value;
        if (oldestKey !== undefined) this.warmedAt.delete(oldestKey);
      }
      this.warmedAt.set(normalizedUrl, now);
      enqueued += 1;
      void queue
        .enqueue({
          conversationId: target.conversationId,
          messageId: target.messageId,
          rawUrl: target.rawUrl,
          normalizedUrl,
          authorId: target.authorId,
          isWarmup: true,
        })
        .then((ok) => {
          // При ошибке Redis снимаем cooldown, чтобы следующий просмотр повторил попытку.
          if (ok === false && this.warmedAt.get(normalizedUrl) === now) {
            this.warmedAt.delete(normalizedUrl);
          }
        })
        .catch(() => {
          if (this.warmedAt.get(normalizedUrl) === now) this.warmedAt.delete(normalizedUrl);
        });
    }
  }

  private toDto(row: {
    normalizedUrl: string;
    status: string;
    title: string | null;
    description: string | null;
    siteName: string | null;
    imageFileId: string | null;
  }): LinkPreviewDto {
    // failed/blocked — карточка-заглушка ИЗ ДОМЕНА (бот-блокировка/SSRF):
    // домен всегда берём из URL строки (siteName у blocked не пишется).
    const stub = urlDomain(row.siteName || row.normalizedUrl);
    return {
      status: row.status as LinkPreviewDto['status'],
      title: row.status === 'ready' ? row.title : null,
      description: row.status === 'ready' ? row.description : null,
      siteName: row.status === 'ready' ? (row.siteName ?? stub) : stub,
      imageUrl:
        row.status === 'ready' && row.imageFileId
          ? this.signedUrls.fileContentUrl(row.imageFileId)
          : null,
    };
  }

  /** Воркер: конвейер одной задачи. Идемпотентен (кэш по normalizedUrl). */
  async processJob(job: LinkPreviewJob): Promise<void> {
    try {
      assertFetchableUrl(job.rawUrl);
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        await this.repo.upsertBlocked(job.normalizedUrl);
        await this.emitReady(job);
        return;
      }
      throw error;
    }

    // Self-link: карточка из домена без внешнего фетча (спека #212).
    if (isSelfDomain(job.rawUrl, SELF_HOSTS)) {
      const result = await this.repo.upsertReady(job.normalizedUrl, {
        title: null,
        description: null,
        siteName: urlDomain(job.rawUrl),
        imageFileId: null,
      });
      if (!result || result.changed) await this.emitReady(job);
      return;
    }

    // Фоновый SWR-допрогрев при чтении (#1675) не тратит личный часовой лимит
    // автора старого сообщения (ограничен WARMUP_MAX_PER_CALL + warmedAt + concurrency).
    if (!job.isWarmup && !(await this.rateLimiter.allow(job.authorId))) {
      this.logger.info({ authorId: job.authorId }, 'Превью: per-user лимит фетчей');
      return; // без кэша: задача повторится, когда счётчик ослабнет
    }

    try {
      const result = await linkpeekPreview(job.rawUrl, {
        timeout: 8000,
        maxBytes: 30_000,
        userAgent: PREVIEW_USER_AGENT,
        followRedirects: true,
        maxRedirects: 3,
        allowPrivateIPs: false,
        // Pinned-DNS агент: каждое соединение (и редирект-хопы) резолвится и
        // проверяется ЗДЕСЬ против приватных диапазонов (security-ревью:
        // linkpeek проверяет только литеральные IP хоста).
        fetch: ssrfGuardedFetch as typeof globalThis.fetch,
      });
      // linkpeek не бросает исключение на HTTP 4xx/5xx — возвращённую страницу
      // ошибки (404 «Страница не найдена», 403, 502 и т.п.) нельзя сохранять как
      // ready на 24ч: переводим в короткий отрицательный кэш failed (#1643).
      if (
        typeof result.statusCode === 'number' &&
        (result.statusCode < 200 || result.statusCode >= 300)
      ) {
        this.logger.info(
          { domain: urlDomain(job.normalizedUrl), statusCode: result.statusCode },
          'Превью: внешний сервер вернул неуспешный HTTP-статус',
        );
        await this.repo.upsertFailed(job.normalizedUrl);
        await this.emitReady(job, { skipIfReady: true });
        return;
      }
      const imageFileId = result.image
        ? await this.saveImageDerivative(result.image, job.authorId, urlDomain(job.rawUrl))
        : null;
      const saved = await this.repo.upsertReady(job.normalizedUrl, {
        title: clampField(result.title, FIELD_LIMITS.title),
        description: clampField(result.description, FIELD_LIMITS.description),
        siteName: clampField(result.siteName, FIELD_LIMITS.siteName) ?? urlDomain(job.rawUrl),
        imageFileId,
      });
      const prevImageFileId = saved?.previousImageFileId ?? null;
      if (prevImageFileId && prevImageFileId !== imageFileId) {
        await this.storage
          .trash?.([prevImageFileId], { deletedBy: null, reason: 'link_preview_expired' })
          .catch(() => undefined);
      }
      if (!saved || saved.changed) await this.emitReady(job);
    } catch (error) {
      // Блок нашего pinned-DNS агента приходит ОБЁРНУТЫМ (undici TypeError
      // «fetch failed» с cause=SsrfBlockedError; linkpeek добавляет свою
      // обёртку) — ищем признак блока по всей цепочке причин.
      const blocked =
        (error instanceof LinkpeekError && error.code === 'PRIVATE_NETWORK_BLOCKED') ||
        hasSsrfBlockCause(error);
      if (blocked) {
        await this.repo.upsertBlocked(job.normalizedUrl);
        await this.emitReady(job);
        return;
      }
      // Сеть/таймаут/бот-блокировка — отрицательный кэш на час (заглушка).
      this.logger.info(
        { domain: urlDomain(job.normalizedUrl), err: error },
        'Превью: фетч не удался',
      );
      await this.repo.upsertFailed(job.normalizedUrl);
      await this.emitReady(job, { skipIfReady: true });
    }
  }

  /** og:image → SILO (без хотлинков): РУЧНОЙ цикл редиректов (≤3, паттерн
   *  linkpeek manual+Location) — на КАЖДОМ хопе полный гвард адреса
   *  (схема/порт/креды/литеральный приватный IP; security-ревью: Node
   *  net.connect для литералов не зовёт lookup агента), DNS-имена хопов —
   *  за pinned-DNS агентом. Стрим ≤ 2 МБ, sharp-дериват ≤640px webp (#139),
   *  лимит пикселей 4096². Любой сбой/блок картинки — карточка БЕЗ картинки
   *  (fail-closed, превью живёт текстом). */
  private async fetchImageGuarded(rawImageUrl: string): Promise<Response | null> {
    let current = rawImageUrl;
    for (let hop = 0; hop <= 3; hop += 1) {
      assertFetchableUrl(current);
      const res = await ssrfGuardedFetch(current, {
        signal: AbortSignal.timeout(8000),
        headers: { 'user-agent': PREVIEW_USER_AGENT },
        redirect: 'manual',
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        if (!location) return null;
        await res.body?.cancel().catch(() => undefined);
        current = new URL(location, current).toString();
        continue;
      }
      return res.ok ? res : null;
    }
    return null; // больше трёх хопов — спека
  }

  private async saveImageDerivative(
    rawImageUrl: string,
    ownerId: string,
    domain: string,
  ): Promise<string | null> {
    try {
      const res = await this.fetchImageGuarded(rawImageUrl);
      if (!res || !res.ok || !res.body) return null;
      const chunks: Buffer[] = [];
      let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value!.byteLength;
        if (size > IMAGE_MAX_BYTES) return null;
        chunks.push(Buffer.from(value!));
      }
      const image = await sharp(Buffer.concat(chunks), {
        failOn: 'none',
        limitInputPixels: 4096 * 4096,
      })
        .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80 })
        .toBuffer();
      const { fileId } = await this.storage.save(
        {
          ownerId,
          name: `link-preview-${domain}.webp`,
          mime: 'image/webp',
          size: image.byteLength,
        },
        Readable.from(image),
      );
      return fileId;
    } catch (error) {
      this.logger.info({ domain, err: error }, 'Превью: картинка не сохранена');
      return null;
    }
  }

  /** WS-событие дозревания (outbox, I9): клиенты патчат карточку на месте.
   *  Статус берётся строго из БД (`cached.status`), чтобы сбой фонового SWR-
   *  обновления никогда не перетирал живую `ready`-карточку на `failed` (#1675). */
  private async emitReady(
    job: LinkPreviewJob,
    options: { skipIfReady?: boolean } = {},
  ): Promise<void> {
    const cached = (await this.repo.findAlive([job.normalizedUrl])).get(job.normalizedUrl);
    if (!cached) return;
    if (options.skipIfReady && cached.status === 'ready') return;
    const preview = this.toDto(cached);
    await this.txRunner.run(async (tx) => {
      await this.eventBus.emit(
        tx,
        CHAT_EVENTS.LINK_PREVIEW_READY,
        {
          conversationId: job.conversationId,
          messageId: job.messageId,
          url: job.rawUrl,
          preview,
        },
        { actorId: job.authorId, aggregateType: 'conversation', aggregateId: job.conversationId },
      );
    });
  }
}

/** Признак SSRF-блока в цепочке ошибок (undici/linkpeek оборачивают наш
 *  SsrfBlockedError из lookup-гварда агента): до 5 причин вглубь. */
function hasSsrfBlockCause(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (current instanceof SsrfBlockedError) return true;
    const message = current instanceof Error ? current.message : String(current);
    if (message.includes('private dns record') || message.includes('private address')) return true;
    current = (current as Error & { cause?: unknown }).cause;
  }
  return false;
}
