import type { ProjectFeedCard } from '@nodus/contracts';

/** Направление стрелки навигации к ближайшей непрочитанной карточке «Ленты». */
export type UnreadFeedDirection = 'up' | 'down';

/**
 * Выбирает ближайшую к текущему экрану непрочитанную карточку и направление стрелки (канон #1297):
 * приоритет срочных молний → важных (красных) → остальных; при открытой карточке предпочитаем следующую.
 */
export function pickNearestUnreadCard(
  unreadCards: readonly ProjectFeedCard[],
  activeCardId: string | null,
  viewport: HTMLElement | null,
): { card: ProjectFeedCard; direction: UnreadFeedDirection } | null {
  if (unreadCards.length === 0) return null;
  const urgent = unreadCards.filter((c) => c.unread.urgent > 0);
  const important = unreadCards.filter((c) => c.unread.important > 0);
  const base = urgent.length > 0 ? urgent : important.length > 0 ? important : unreadCards;
  const others = activeCardId ? base.filter((c) => c.id !== activeCardId) : base;
  const pool = others.length > 0 ? others : base;

  const vpRect = viewport ? viewport.getBoundingClientRect() : null;
  let best: { card: ProjectFeedCard; direction: UnreadFeedDirection; distance: number } | null =
    null;

  for (const card of pool) {
    let direction: UnreadFeedDirection = 'up';
    let distance = Number.POSITIVE_INFINITY;
    const el = viewport?.querySelector<HTMLElement>(`[data-feed-card-id="${CSS.escape(card.id)}"]`);
    if (el && vpRect) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= vpRect.top + 8) {
        direction = 'up';
        distance = vpRect.top - rect.bottom;
      } else if (rect.top >= vpRect.bottom - 8) {
        direction = 'down';
        distance = rect.top - vpRect.bottom;
      } else {
        direction = 'up';
        distance = 0;
      }
    }
    if (!best || distance < best.distance) best = { card, direction, distance };
  }

  return best ? { card: best.card, direction: best.direction } : null;
}
