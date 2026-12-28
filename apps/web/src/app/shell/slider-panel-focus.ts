import { isModalLayerOpen } from '../../shared/attention/modal-layers.js';
import { isInHiddenTab } from '../../shared/lib/overlay-layers.js';

/** Селектор потенциально фокусируемых элементов внутри слайдера (исключает disabled и hidden-инпуты, W16-04). */
export const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Проверяет, доступен ли элемент для фокуса клавиатурой (исключает inert/hidden/aria-disabled, W16-04). */
export function isFocusableNode(node: HTMLElement): boolean {
  if (node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true') return false;
  if (node.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  const style = getComputedStyle(node);
  return style.display !== 'none' && style.visibility !== 'hidden';
}

/** Проверяет, перекрыт ли слайдер внешним модальным слоем (реестр или живой DOM, W16-04). */
export function hasOpenModalOverlay(): boolean {
  if (isModalLayerOpen()) return true;
  const nodes = document.querySelectorAll(
    '[data-slot="dialog-content"][data-state="open"], [data-slot="sheet-content"][data-state="open"], [data-slot="alert-dialog-content"][data-state="open"], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
  );
  for (const node of nodes) {
    if (isInHiddenTab(node)) continue;
    if (node.closest('[data-card-surface]') === null) return true;
  }
  return false;
}

/** Зацикливает Tab/Shift+Tab внутри слайдера, уступая поповерам и верхним модалкам (W16-04). */
export function handleSliderTabKey(
  event: KeyboardEvent,
  panel: HTMLElement | null,
  hasPopper: boolean,
): void {
  if (hasPopper || hasOpenModalOverlay() || !panel) return;
  const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isFocusableNode,
  );
  if (focusables.length === 0) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !panel.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}
