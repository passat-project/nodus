/**
 * Строка бара: либо единственный flex-ряд внутри контейнера, либо сам контейнер.
 * Общая геометрия для замера ширины и отпечатка состава кнопок (#1539).
 */
export function actionBarRow(containerEl: HTMLElement): HTMLElement {
  const firstChild = containerEl.firstElementChild as HTMLElement | null;
  const isWrappedRow =
    firstChild !== null &&
    containerEl.children.length === 1 &&
    getComputedStyle(firstChild).display.includes('flex') &&
    !firstChild.hasAttribute('data-bar-item');
  return isWrappedRow ? firstChild : containerEl;
}

/**
 * Отпечаток состава бара по доступным именам кнопок (не зависит от compact-режима:
 * подписи скрыты визуально, но `aria-label` остаётся). Нужен, чтобы в compact
 * заметить смену кнопок/переходов и заново измерить полную ширину.
 */
export function actionBarSignature(containerEl: HTMLElement): string {
  const rowEl = actionBarRow(containerEl);
  const parts: string[] = [];
  for (const child of Array.from(rowEl.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (child.hasAttribute('data-bar-spacer')) continue;
    if (getComputedStyle(child).display === 'none') continue;
    const buttons =
      child.tagName === 'BUTTON'
        ? [child]
        : Array.from(child.querySelectorAll<HTMLElement>('button'));
    if (buttons.length === 0) {
      parts.push(`t:${(child.textContent ?? '').replace(/\s+/gu, ' ').trim()}`);
      continue;
    }
    for (const button of buttons) {
      if (getComputedStyle(button).display === 'none') continue;
      const label =
        button.getAttribute('aria-label') ??
        (button.textContent ?? '').replace(/\s+/gu, ' ').trim();
      parts.push(`b:${label}:${button.hasAttribute('data-action-primary') ? '1' : '0'}`);
    }
  }
  return parts.join('|');
}
