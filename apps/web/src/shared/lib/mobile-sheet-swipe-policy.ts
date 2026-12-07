import { isEditableElement } from './use-visual-viewport-keyboard.js';

/** Порог свайпа вниз (px), при котором сначала сворачивается открытая клавиатура. */
const KEYBOARD_DISMISS_PX = 64;

/**
 * Пороги закрытия обычной шторки (список, меню, пустая форма) — строго по дистанции,
 * без зависимости от скорости: быстрое короткое смахивание шторку не закрывает (#1283).
 */
const CLEAN_DISTANCE_RATIO = 0.4;
const CLEAN_MIN_DISTANCE_PX = 150;
const CLEAN_MAX_DISTANCE_PX = 260;

/** Пороги закрытия заполненной формы (есть введённый текст): осознанное протягивание на половину высоты. */
const DIRTY_DISTANCE_RATIO = 0.5;
const DIRTY_MIN_DISTANCE_PX = 200;
const DIRTY_MAX_DISTANCE_PX = 320;

/** Типы `<input>`, не являющиеся пользовательским текстовым вводом формы (или служебный поиск). */
const NON_FORM_INPUT_TYPES = new Set([
  'hidden',
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'search',
]);

/** Признак поля поиска по подписи/плейсхолдеру (поисковый запрос в пикере не считается заполненной формой). */
const SEARCH_HINT_RE = /поиск|найти|search/i;

/** Итоговое действие после отпускания свайпа вниз по шторке. */
export type SheetSwipeAction = 'close' | 'dismiss-keyboard' | 'snap-back';

/**
 * Проверяет, открыта ли сейчас экранная клавиатура для поля внутри указанной шторки.
 * Читает `--keyboard-inset`, выставляемый `useVisualViewportKeyboard`.
 */
export function isSheetKeyboardActive(sheet: HTMLElement): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !sheet.contains(active) || !isEditableElement(active)) {
    return false;
  }
  const raw = document.documentElement.style.getPropertyValue('--keyboard-inset');
  const inset = Number.parseInt(raw, 10);
  return Number.isFinite(inset) && inset > 0;
}

/**
 * Проверяет, содержит ли шторка-форма уже введённые пользователем данные (dirty state),
 * чтобы защитить их от случайного закрытия (#1283).
 */
export function hasSheetUserInput(sheet: HTMLElement): boolean {
  const isFormSheet = sheet.matches('[data-mobile-form]') || sheet.querySelector('form') !== null;
  if (!isFormSheet) return false;

  const fields = sheet.querySelectorAll<HTMLElement>('input, textarea, [contenteditable="true"]');
  for (const field of fields) {
    if (field.getAttribute('role') === 'searchbox' || field.hasAttribute('data-sheet-search')) {
      continue;
    }
    if (field instanceof HTMLInputElement) {
      if (field.disabled || field.readOnly || NON_FORM_INPUT_TYPES.has(field.type)) continue;
      const hint = `${field.getAttribute('aria-label') ?? ''} ${field.placeholder ?? ''}`;
      if (SEARCH_HINT_RE.test(hint)) continue;
      if (field.value.trim().length > 0) return true;
      continue;
    }
    if (field instanceof HTMLTextAreaElement) {
      if (field.disabled || field.readOnly) continue;
      if (field.value.trim().length > 0) return true;
      continue;
    }
    if (field.isContentEditable && (field.textContent ?? '').trim().length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Вычисляет порог дистанции (px) для закрытия шторки свайпом вниз в зависимости от её высоты
 * и наличия введённых данных.
 */
export function getSheetDismissDistancePx(sheetHeight: number, dirty: boolean): number {
  const h = Math.max(0, sheetHeight);
  if (dirty) {
    return Math.max(
      DIRTY_MIN_DISTANCE_PX,
      Math.min(DIRTY_MAX_DISTANCE_PX, Math.round(h * DIRTY_DISTANCE_RATIO)),
    );
  }
  return Math.max(
    CLEAN_MIN_DISTANCE_PX,
    Math.min(CLEAN_MAX_DISTANCE_PX, Math.round(h * CLEAN_DISTANCE_RATIO)),
  );
}

/**
 * Принимает решение по завершении свайпа вниз по шторке (#1283, вердикт владельца 07.12):
 * 1. Если открыта клавиатура в поле этой шторки — первый свайп вниз (≥ 64px) только убирает её;
 * 2. Закрытие шторки — строго по пройденной дистанции, без зависимости от скорости (короткий
 *    быстрый жест не захлопывает форму): ≥ 40% высоты (150–260px) для обычных шторок и ≥ 50%
 *    (200–320px) для формы с введённым текстом.
 */
export function resolveSheetSwipeAction(params: {
  sheet: HTMLElement;
  dy: number;
}): SheetSwipeAction {
  const { sheet, dy } = params;

  if (isSheetKeyboardActive(sheet)) {
    return dy >= KEYBOARD_DISMISS_PX ? 'dismiss-keyboard' : 'snap-back';
  }

  const dirty = hasSheetUserInput(sheet);
  const threshold = getSheetDismissDistancePx(sheet.offsetHeight, dirty);
  return dy >= threshold ? 'close' : 'snap-back';
}
