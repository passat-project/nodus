/**
 * Подписка на жест удержания микрофона (#1301). Слушатели живут на `window`,
 * потому что кнопка микрофона размонтируется сразу после старта записи
 * (строка ввода сменяется панелью). Контекстное меню и выделение гасятся на
 * время жеста. Возвращает функцию отписки.
 */
export interface VoiceHoldWindowHandlers {
  onMove: (event: PointerEvent) => void;
  onUp: (event: PointerEvent) => void;
  onCancel: (event: PointerEvent) => void;
  onBlur: () => void;
}

export function bindVoiceHoldWindowListeners({
  onMove,
  onUp,
  onCancel,
  onBlur,
}: VoiceHoldWindowHandlers): () => void {
  const menu = (event: Event) => event.preventDefault();
  const select = (event: Event) => event.preventDefault();

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('blur', onBlur);
  window.addEventListener('contextmenu', menu);
  window.addEventListener('selectstart', select);

  return () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('contextmenu', menu);
    window.removeEventListener('selectstart', select);
  };
}
