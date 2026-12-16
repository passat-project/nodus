/**
 * Геометрия прокрутки к плашке «Непрочитанные сообщения» (#1569, #1611):
 * единый расчёт контекста сверху над плашкой и дожатия до самого низа
 * для открытия чата (`UnreadAnchor`) и фоновой подкрутки свёрнутого/неактивного
 * окна (`useIncomingFollow`).
 */

/**
 * Минимальный верхний зазор над плашкой «Непрочитанные сообщения» (px),
 * при котором плашка остаётся ниже плавающей даты `DayBubble` (~30 px), а весь
 * хвост непрочитанных вместе с чипом «Просмотрено» целиком помещается в экран (#1611).
 */
export const UNREAD_FIT_MIN_TOP_PX = 44;

/**
 * Контекст старых сообщений над плашкой «Непрочитанные сообщения» (#1569):
 * ~18 % высоты вьюпорта в пределах [96..180] px, чтобы сверху оставались видны
 * 1–2 предыдущих сообщения и плашка сразу бросалась в глаза, не прилипая к шапке.
 */
export function unreadDividerContextMargin(viewportHeight: number): number {
  if (viewportHeight <= 0) return 112;
  return Math.min(180, Math.max(96, Math.round(viewportHeight * 0.18)));
}

/**
 * Вычисляет целевой `scrollTop` для позиционирования на плашке/первом
 * непрочитанном сообщении (#1569, #1611):
 * - при нулевой высоте вьюпорта (`clientHeight <= 0`) возвращает `null`
 *   (дотяжка откладывается до восстановления геометрии при развороте);
 * - если весь хвост от верха плашки до самого дна (включая все непрочитанные
 *   и чип «Просмотрено») помещается в экран с минимальным верхним зазором
 *   `UNREAD_FIT_MIN_TOP_PX` — возвращает самый низ (`fitsToBottom: true`, `gap = 0`),
 *   уступая избыток верхнего контекста ради чистого показа чипа без стрелки «вниз»;
 * - если хвост не помещается на один экран — зажимает прокрутку так, чтобы плашка
 *   встала с полным контекстом `unreadDividerContextMargin` (`96..180 px`) сверху:
 *   при этом за сгибом остаётся не меньше `96 - 44 = 52 px`, и последнее сообщение
 *   гарантированно не прочитывается случайно.
 */
export function resolveUnreadAnchorScroll(
  viewport: HTMLElement,
  anchorEl: HTMLElement | null,
): { scrollTop: number; fitsToBottom: boolean } | null {
  if (viewport.clientHeight <= 0) return null;
  const bottomTarget = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  if (!anchorEl) return { scrollTop: bottomTarget, fitsToBottom: true };
  const vpRect = viewport.getBoundingClientRect();
  const anchorRect = anchorEl.getBoundingClientRect();
  if (vpRect.height <= 0 || anchorRect.height <= 0) {
    return { scrollTop: bottomTarget, fitsToBottom: true };
  }
  const anchorOffsetInContent = anchorRect.top - vpRect.top + viewport.scrollTop;
  const maxTopToKeepVisible = Math.max(0, anchorOffsetInContent - UNREAD_FIT_MIN_TOP_PX);
  if (bottomTarget <= maxTopToKeepVisible) {
    return { scrollTop: bottomTarget, fitsToBottom: true };
  }
  const contextMargin = unreadDividerContextMargin(viewport.clientHeight);
  const maxTopToKeepAnchor = Math.max(0, anchorOffsetInContent - contextMargin);
  return {
    scrollTop: Math.min(bottomTarget, maxTopToKeepAnchor),
    fitsToBottom: false,
  };
}

/**
 * Целевой `scrollTop` для фоновой подкрутки к новым сообщениям, когда
 * пользователь был у низа ленты, но окно свёрнуто/не в фокусе (#1569, #1611).
 */
export function backgroundUnreadScrollTop(
  viewport: HTMLElement,
  anchorEl: HTMLElement | null,
): number | null {
  return resolveUnreadAnchorScroll(viewport, anchorEl)?.scrollTop ?? null;
}
