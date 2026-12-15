/**
 * Геометрия прокрутки к плашке «Непрочитанные сообщения» (#1569):
 * единый расчёт контекста сверху над плашкой для открытия чата (`UnreadAnchor`)
 * и фоновой подкрутки свёрнутого/неактивного окна (`useIncomingFollow`).
 */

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
 * Целевой `scrollTop` для фоновой подкрутки к новым сообщениям, когда
 * пользователь был у низа ленты, но окно свёрнуто/не в фокусе (#1569):
 * - если вьюпорт свёрнут до нулевой высоты (`clientHeight <= 0`), возвращает `null`
 *   (дотяжка откладывается до восстановления геометрии при развороте);
 * - если новые сообщения помещаются на экран вместе с плашкой и контекстом сверху —
 *   возвращает самый низ (`scrollHeight - clientHeight`), чтобы все новые были видны;
 * - если новых сообщений больше экрана (например, 100) — зажимает прокрутку так,
 *   чтобы плашка/первое непрочитанное оставалось в верхней зоне экрана с контекстом
 *   сверху и ранние сообщения не проскакивали и не прочитывались случайно.
 */
export function backgroundUnreadScrollTop(
  viewport: HTMLElement,
  anchorEl: HTMLElement | null,
): number | null {
  if (viewport.clientHeight <= 0) return null;
  const bottomTarget = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  if (!anchorEl) return bottomTarget;
  const vpRect = viewport.getBoundingClientRect();
  const anchorRect = anchorEl.getBoundingClientRect();
  if (vpRect.height <= 0 || anchorRect.height <= 0) return bottomTarget;
  const anchorOffsetInContent = anchorRect.top - vpRect.top + viewport.scrollTop;
  const contextMargin = unreadDividerContextMargin(viewport.clientHeight);
  const maxTopToKeepAnchor = Math.max(0, anchorOffsetInContent - contextMargin);
  return Math.min(bottomTarget, maxTopToKeepAnchor);
}
