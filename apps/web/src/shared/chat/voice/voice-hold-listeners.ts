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
  /** Системный сбой/уход из приложения/Esc — жест не должен зависнуть. */
  onAbort: () => void;
}

export function bindVoiceHoldWindowListeners({
  onMove,
  onUp,
  onCancel,
  onAbort,
}: VoiceHoldWindowHandlers): () => void {
  const menu = (event: Event) => event.preventDefault();
  const select = (event: Event) => event.preventDefault();
  const visibility = () => {
    if (document.visibilityState === 'hidden') onAbort();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') onAbort();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('blur', onAbort);
  window.addEventListener('keydown', keydown);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('contextmenu', menu);
  window.addEventListener('selectstart', select);

  return () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onAbort);
    window.removeEventListener('keydown', keydown);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('contextmenu', menu);
    window.removeEventListener('selectstart', select);
  };
}
