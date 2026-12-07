/** Комфортный запас (px) сверху и снизу вокруг сфокусированного поля ввода. */
const TOP_MARGIN_PX = 20;
const BOTTOM_MARGIN_PX = 24;

/** Находит ближайший внутренний вертикальный скролл-контейнер поля (не `html`/`body`). */
export function findScrollParent(field: HTMLElement): HTMLElement | null {
  for (let el = field.parentElement; el; el = el.parentElement) {
    if (el === document.body || el === document.documentElement) break;
    const style = window.getComputedStyle(el);
    const scrollableY = style.overflowY === 'auto' || style.overflowY === 'scroll';
    if (scrollableY && el.scrollHeight > el.clientHeight + 2) {
      return el;
    }
  }
  return null;
}

/** Вычисляет верхнюю границу липкого футера (если он перекрывает низ контейнера). */
function stickyFooterTop(container: HTMLElement): number | null {
  const host = container.closest<HTMLElement>(
    '[data-mobile-form],[data-slot="sheet-content"],[data-card-surface]',
  );
  if (!host) return null;
  const footer = host.querySelector<HTMLElement>('[data-slot="dialog-footer"],[data-sheet-footer]');
  if (!footer || footer === container || !container.contains(footer)) return null;
  const rect = footer.getBoundingClientRect();
  return rect.height > 0 ? rect.top : null;
}

/**
 * Плавно прокручивает ближайший внутренний контейнер формы/карточки так, чтобы
 * активное поле ввода (вместе с его `<label>`) не перекрывалось экранной клавиатурой
 * и липким футером действий (#1283).
 * Композер чата (`[data-mobile-keyboard-safe]`) приклеен к низу сам — не трогаем.
 */
export function scrollFocusedFieldIntoView(field: HTMLElement): boolean {
  if (!field.isConnected || field.closest('[data-mobile-keyboard-safe]')) return false;

  const target = field.closest<HTMLElement>('label') ?? field;
  const targetRect = target.getBoundingClientRect();
  if (targetRect.height <= 0) return false;

  const vv = window.visualViewport;
  const viewportTop = vv ? vv.offsetTop : 0;
  const viewportBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const container = findScrollParent(field);

  if (!container) {
    // Нет внутреннего скроллера — подстрахуемся нативным scrollIntoView только если поле перекрыто.
    if (targetRect.bottom > viewportBottom - BOTTOM_MARGIN_PX || targetRect.top < viewportTop) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      return true;
    }
    return false;
  }

  const containerRect = container.getBoundingClientRect();
  const visibleTop = Math.max(containerRect.top, viewportTop) + TOP_MARGIN_PX;
  const footerTop = stickyFooterTop(container);
  const hardBottom = Math.min(
    containerRect.bottom,
    viewportBottom,
    footerTop !== null ? footerTop : Number.POSITIVE_INFINITY,
  );
  const visibleBottom = hardBottom - BOTTOM_MARGIN_PX;

  // Поле вместе с подписью уже целиком в видимой зоне — не дёргаем скролл.
  if (targetRect.top >= visibleTop && targetRect.bottom <= visibleBottom) {
    return false;
  }

  let delta = 0;
  if (targetRect.bottom > visibleBottom) {
    // Поднимаем поле над клавиатурой/футером, не уводя его верх выше visibleTop.
    const maxPushUp = Math.max(0, targetRect.top - visibleTop);
    delta = Math.min(targetRect.bottom - visibleBottom, maxPushUp);
  } else if (targetRect.top < visibleTop) {
    delta = targetRect.top - visibleTop;
  }

  if (Math.abs(delta) < 4) return false;
  const nextTop = Math.max(0, container.scrollTop + delta);
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top: nextTop, behavior: 'smooth' });
  } else {
    container.scrollTop = nextTop;
  }
  return true;
}
