import type { LinkPreviewQueue } from './link-preview.queue.js';
import { normalizeUrl } from './url-normalize.js';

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

/**
 * Хранитель cooldown-карты и постановщик фонового SWR-допрогрева превью ссылок (#1675).
 * Вынесен из `LinkPreviewService` ради соблюдения I5 (`≤ 300` строк) и тестируемости.
 */
export class LinkPreviewWarmupScheduler {
  /** LRU-карта недавно поставленных на допрогрев URL (нормализованный URL → время мс). */
  private readonly warmedAt = new Map<string, number>();

  /** Ставит на фоновый допрогрев только отсутствующие или просроченные (не `blocked`) URL. */
  schedule(
    queue: LinkPreviewQueue,
    targets: LinkPreviewWarmupTarget[],
    cached: Map<string, { status: string; isExpired?: boolean }>,
  ): void {
    const now = Date.now();
    let enqueued = 0;
    for (const target of targets) {
      if (enqueued >= WARMUP_MAX_PER_CALL) break;
      const normalizedUrl = normalizeUrl(target.rawUrl);
      if (!normalizedUrl) continue;
      const row = cached.get(normalizedUrl);
      if (row && (row.status === 'blocked' || !row.isExpired)) continue;
      // Обход per-user rate limit (`isWarmup: true`) допускается строго для SWR-обновления
      // уже существующей просроченной `ready`-записи; новые/просроченные `failed` URL всегда
      // проходят через `rateLimiter.allow(authorId)` (#1711).
      const isSwrRefresh = Boolean(row && row.status === 'ready' && row.isExpired);
      const lastWarmed = this.warmedAt.get(normalizedUrl);
      if (lastWarmed !== undefined && now - lastWarmed < WARMUP_COOLDOWN_MS) continue;
      // Переустанавливаем ключ (delete → set), чтобы порядок в Map отражал реальный LRU.
      this.warmedAt.delete(normalizedUrl);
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
          isWarmup: isSwrRefresh,
        })
        .then((ok) => {
          // При отказе Redis снимаем cooldown, чтобы следующий просмотр повторил попытку.
          if (ok === false && this.warmedAt.get(normalizedUrl) === now) {
            this.warmedAt.delete(normalizedUrl);
          }
        })
        .catch(() => {
          if (this.warmedAt.get(normalizedUrl) === now) this.warmedAt.delete(normalizedUrl);
        });
    }
  }
}
