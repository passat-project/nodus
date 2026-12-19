import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';

/** Строка кэша превью (снапшот для DTO/воркера). */
export interface LinkPreviewRow {
  normalizedUrl: string;
  status: 'pending' | 'ready' | 'failed' | 'blocked';
  title: string | null;
  description: string | null;
  siteName: string | null;
  imageFileId: string | null;
  faviconFileId: string | null;
  fetchedAt: Date | null;
  expiresAt: Date | null;
  /** Истёк ли TTL (для stale-while-revalidate: `ready` показывается, но тихо обновляется). */
  isExpired?: boolean;
}

const COLS = Prisma.sql`
  normalized_url AS "normalizedUrl", status, title, description,
  site_name AS "siteName", image_file_id AS "imageFileId",
  favicon_file_id AS "faviconFileId", fetched_at AS "fetchedAt",
  expires_at AS "expiresAt",
  (expires_at IS NOT NULL AND expires_at <= now()) AS "isExpired"
`;

/** TTL кэша (#212): готовое 24ч, отрицательное 1ч, blocked бессрочно. */
export const READY_TTL_MS = 24 * 3600 * 1000;
export const FAILED_TTL_MS = 3600 * 1000;

/**
 * Кэш link_previews (#212, ADR-0018): единственная точка SQL модуля к своей
 * таблице (Repository pattern). Ключ — нормализованный URL; строки пишут
 * воркер и self-domain short-circuit, читают DTO-обогащение и lazy-прогрев.
 */
@Injectable()
export class LinkPreviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Живые превью по нормализованным URL (страница ≤ 100): expired не
   *  возвращается (воркер перегонит). */
  async findAlive(urls: string[]): Promise<Map<string, LinkPreviewRow>> {
    if (urls.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<LinkPreviewRow[]>(Prisma.sql`
      SELECT ${COLS} FROM link_previews
      WHERE normalized_url = ANY(${urls}::text[])
        AND (expires_at IS NULL OR expires_at > now())
    `);
    return new Map(rows.map((row) => [row.normalizedUrl, row]));
  }

  /** Живая строка под URL (ready/failed в TTL, blocked бессрочно): lazy-
   *  прогрев решает «нужно ли ставить задачу»; expired pending/failed НЕ
   *  блокируют пере-прогрев (задача могла умереть на лимите фетчей). */
  async existsAny(urls: string[]): Promise<Set<string>> {
    if (urls.length === 0) return new Set();
    const rows = await this.prisma.$queryRaw<{ normalizedUrl: string }[]>(Prisma.sql`
      SELECT normalized_url AS "normalizedUrl" FROM link_previews
      WHERE normalized_url = ANY(${urls}::text[])
        AND (expires_at IS NULL OR expires_at > now())
    `);
    return new Set(rows.map((row) => row.normalizedUrl));
  }

  /** Строка «задача поставлена» (pending, TTL час — защита от зависшей
   *  задачи: повторная отправка того же URL перегонит). */
  async markPending(normalizedUrl: string): Promise<void> {
    await this.prisma.$executeRaw(Prisma.sql`
      INSERT INTO link_previews (id, normalized_url, status, expires_at)
      VALUES (gen_random_uuid(), ${normalizedUrl}, 'pending',
              now() + interval '1 hour')
      ON CONFLICT (normalized_url) DO NOTHING
    `);
  }

  /** Результат атомарной записи готового превью (#1238 F4, #1675).
   *  `preserveImageOnNull`: при временном сбое скачивания существующей `og:image`
   *  сохраняем прежнюю картинку `ready`-строки вместо затирания в `NULL`. */
  async upsertReady(
    normalizedUrl: string,
    data: {
      title: string | null;
      description: string | null;
      siteName: string | null;
      imageFileId: string | null;
      preserveImageOnNull?: boolean;
    },
  ): Promise<{ previousImageFileId: string | null; changed: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      // Гарантируем наличие строки до `SELECT ... FOR UPDATE` (иначе при READ COMMITTED
      // параллельные вставки на отсутствующей строке не сериализуются).
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO link_previews (id, normalized_url, status, expires_at)
        VALUES (gen_random_uuid(), ${normalizedUrl}, 'pending', now() + interval '1 hour')
        ON CONFLICT (normalized_url) DO NOTHING
      `);
      const prev = await tx.$queryRaw<
        Array<{
          status: string;
          title: string | null;
          description: string | null;
          siteName: string | null;
          imageFileId: string | null;
        }>
      >(Prisma.sql`
        SELECT status, title, description, site_name AS "siteName", image_file_id AS "imageFileId"
        FROM link_previews
        WHERE normalized_url = ${normalizedUrl}
        FOR UPDATE
      `);
      const existing = prev[0] ?? null;
      const previousImageFileId = existing?.imageFileId ?? null;
      const nextImageFileId =
        data.imageFileId === null && data.preserveImageOnNull && existing?.status === 'ready'
          ? existing.imageFileId
          : data.imageFileId;
      await tx.$executeRaw(Prisma.sql`
        UPDATE link_previews SET
          status = 'ready', title = ${data.title}, description = ${data.description},
          site_name = ${data.siteName}, image_file_id = ${nextImageFileId},
          fetched_at = now(), expires_at = now() + interval '24 hours',
          updated_at = now()
        WHERE normalized_url = ${normalizedUrl}
      `);
      const changed =
        !existing ||
        existing.status !== 'ready' ||
        existing.title !== data.title ||
        existing.description !== data.description ||
        existing.siteName !== data.siteName ||
        existing.imageFileId !== nextImageFileId;
      return {
        previousImageFileId:
          previousImageFileId && previousImageFileId !== nextImageFileId
            ? previousImageFileId
            : null,
        changed,
      };
    });
  }

  /** Превью для показа (stale-while-revalidate, #1675): возвращает все живые
   *  строки И уже готовые `ready`-карточки с истёкшим TTL (с флагом `isExpired`),
   *  чтобы превью на старых сообщениях не пропадали через 24 часа и тихо
   *  обновлялись в фоне. */
  async findForDisplay(urls: string[]): Promise<Map<string, LinkPreviewRow>> {
    if (urls.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<LinkPreviewRow[]>(Prisma.sql`
      SELECT ${COLS} FROM link_previews
      WHERE normalized_url = ANY(${urls}::text[])
        AND (expires_at IS NULL OR expires_at > now() OR status = 'ready')
    `);
    return new Map(rows.map((row) => [row.normalizedUrl, row]));
  }

  /** Просроченные записи кэша превью ссылок с картинками (для уборки #1238 F4).
   *  `ready`-карточки намеренно исключены (#1675): они отображаются по SWR
   *  и после истечения 24ч, а старая картинка уходит в корзину только при
   *  замене новым успешным фетчем в `upsertReady`. */
  async findExpiredImageFileIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ imageFileId: string }>>(Prisma.sql`
      SELECT DISTINCT image_file_id AS "imageFileId" FROM link_previews
      WHERE image_file_id IS NOT NULL
        AND status <> 'ready'
        AND expires_at IS NOT NULL
        AND expires_at < now()
    `);
    return rows.map((r) => r.imageFileId);
  }

  /** Сбрасывает `image_file_id` у просроченных не-`ready` записей кэша и возвращает их старые `fileId` (#1238 F4, #1675). */
  async clearExpiredImageFileIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ imageFileId: string }>>(Prisma.sql`
      WITH expired AS (
        SELECT id, image_file_id
        FROM link_previews
        WHERE image_file_id IS NOT NULL
          AND status <> 'ready'
          AND expires_at IS NOT NULL
          AND expires_at < now()
        FOR UPDATE
      )
      UPDATE link_previews lp
      SET image_file_id = NULL, updated_at = now()
      FROM expired
      WHERE lp.id = expired.id
      RETURNING expired.image_file_id AS "imageFileId"
    `);
    return [...new Set(rows.map((r) => r.imageFileId))];
  }

  /** Отрицательный кэш (сетевая ошибка/бот-блокировка/таймаут — час).
   *  Если для URL уже было `ready`-превью или бессрочный SSRF-блок `blocked`
   *  (#1675 SWR), сохраняем статус и исходный `fetched_at` (у `blocked` —
   *  `expires_at = NULL`, у `ready` — не сокращаем оставшийся TTL ниже 1 часа).
   *  Возвращает `changed`, чтобы фоновый warmup не спамил WS при повторном `failed`. */
  async upsertFailed(normalizedUrl: string): Promise<{ changed: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO link_previews (id, normalized_url, status, fetched_at, expires_at)
        VALUES (gen_random_uuid(), ${normalizedUrl}, 'pending', now(), now() + interval '1 hour')
        ON CONFLICT (normalized_url) DO NOTHING
      `);
      const prev = await tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`
        SELECT status FROM link_previews WHERE normalized_url = ${normalizedUrl} FOR UPDATE
      `);
      const prevStatus = prev[0]?.status ?? null;
      await tx.$executeRaw(Prisma.sql`
        UPDATE link_previews SET
          status = CASE
            WHEN status IN ('ready', 'blocked') THEN status
            ELSE 'failed'
          END,
          fetched_at = CASE
            WHEN status IN ('ready', 'blocked') THEN fetched_at
            ELSE now()
          END,
          expires_at = CASE
            WHEN status = 'blocked' THEN NULL
            WHEN status = 'ready' THEN GREATEST(COALESCE(expires_at, now()), now() + interval '1 hour')
            ELSE now() + interval '1 hour'
          END,
          updated_at = now()
        WHERE normalized_url = ${normalizedUrl}
      `);
      return {
        changed: prevStatus !== 'failed' && prevStatus !== 'ready' && prevStatus !== 'blocked',
      };
    });
  }

  /** SSRF-отказ гварда — навсегда (кэш «не ходить», картинка атомарно возвращается для уборки). */
  async upsertBlocked(normalizedUrl: string): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO link_previews (id, normalized_url, status, fetched_at)
        VALUES (gen_random_uuid(), ${normalizedUrl}, 'pending', now())
        ON CONFLICT (normalized_url) DO NOTHING
      `);
      const prev = await tx.$queryRaw<Array<{ imageFileId: string | null }>>(Prisma.sql`
        SELECT image_file_id AS "imageFileId" FROM link_previews
        WHERE normalized_url = ${normalizedUrl}
        FOR UPDATE
      `);
      await tx.$executeRaw(Prisma.sql`
        UPDATE link_previews SET
          status = 'blocked', image_file_id = NULL, expires_at = NULL,
          fetched_at = now(), updated_at = now()
        WHERE normalized_url = ${normalizedUrl}
      `);
      return prev[0]?.imageFileId ?? null;
    });
  }
}
