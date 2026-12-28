/** Ширина кнопки «Ещё» до первого замера (fallback для расчёта, пока шрифты/бейджи не измерены). */
export const TOP_BAR_MORE_WIDTH_FALLBACK = 88;

/**
 * Сколько ведущих вкладок TopBar оставить видимыми при данной ширине полосы (#1881).
 * Всё, что не влезает вместе с кнопкой «Ещё», уходит в компактное меню —
 * подписи вкладок никогда не сжимаются и не обрезаются до одной буквы.
 * `availableWidth <= 0` (jsdom/до первого замера) или пустые ширины — показываем все.
 */
export function fitTopBarTabs(
  tabWidths: readonly number[],
  availableWidth: number,
  moreWidth: number = TOP_BAR_MORE_WIDTH_FALLBACK,
): number {
  const count = tabWidths.length;
  if (count === 0) return 0;
  if (availableWidth <= 0) return count;
  const total = tabWidths.reduce((sum, width) => sum + width, 0);
  if (total <= availableWidth) return count;
  const reserve = moreWidth > 0 ? moreWidth : TOP_BAR_MORE_WIDTH_FALLBACK;
  let used = 0;
  let visible = 0;
  for (let i = 0; i < count; i += 1) {
    const next = used + (tabWidths[i] ?? 0);
    if (next + reserve > availableWidth) break;
    used = next;
    visible = i + 1;
  }
  return visible;
}
