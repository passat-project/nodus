import { isEditableElement } from './use-visual-viewport-keyboard.js';

/** Порог свайпа вниз (px), при котором сначала сворачивается открытая клавиатура. */
const KEYBOARD_DISMISS_PX = 48;
/** Быстрый свайп вниз (px и px/ms) для сворачивания открытой клавиатуры. */
const KEYBOARD_DISMISS_FLICK_PX = 28;
const KEYBOARD_DISMISS_FLICK_VELOCITY = 0.5;

/** Пороги закрытия обычной шторки (список, меню, пустая форма): доля высоты и границы в px. */
const CLEAN_DISTANCE_RATIO = 0.35;
const CLEAN_MIN_DISTANCE_PX = 110;
const CLEAN_MAX_DISTANCE_PX = 200;
/** Уверенный быстрый бросок вниз для обычной шторки (защита от случайного скролла наверх). */
const CLEAN_FLICK_MIN_PX = 72;
const CLEAN_FLICK_MIN_VELOCITY = 0.65;

/** Пороги закрытия заполненной формы (есть введённый текст): длинный осознанный свайп без короткого флика. */
const DIRTY_DISTANCE_RATIO = 0.45;
const DIRTY_MIN_DISTANCE_PX = 160;
const DIRTY_MAX_DISTANCE_PX = 280;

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
 * чтобы защитить их от случайного смахивания коротким жестом (#1283).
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
 * Принимает решение по завершении свайпа вниз по шторке (#1283):
 * 1. Если открыта клавиатура в поле этой шторки — первый свайп вниз только убирает клавиатуру;
 * 2. Если в форме уже есть введённые данные — короткий флик отключён, нужно протянуть ≥ 45% высоты;
 * 3. Для списков, меню и пустых форм — дистанция ≥ 35% высоты или уверенный флик вниз.
 */
export function resolveSheetSwipeAction(params: {
  sheet: HTMLElement;
  dy: number;
  velocity: number;
  /** Смещение на последнем шаге жеста: отрицательное означает, что палец потянули обратно вверх. */
  lastStepDy?: number;
}): SheetSwipeAction {
  const { sheet, dy, velocity, lastStepDy = 1 } = params;
  const movingDown = lastStepDy >= 0;

  if (isSheetKeyboardActive(sheet)) {
    const dismissKeyboard =
      dy >= KEYBOARD_DISMISS_PX ||
      (movingDown &&
        dy >= KEYBOARD_DISMISS_FLICK_PX &&
        velocity >= KEYBOARD_DISMISS_FLICK_VELOCITY);
    return dismissKeyboard ? 'dismiss-keyboard' : 'snap-back';
  }

  const dirty = hasSheetUserInput(sheet);
  const threshold = getSheetDismissDistancePx(sheet.offsetHeight, dirty);
  if (dy >= threshold) return 'close';

  // Заполненную форму нельзя случайно закрыть коротким быстрым смахиванием.
  if (!dirty && movingDown && dy >= CLEAN_FLICK_MIN_PX && velocity >= CLEAN_FLICK_MIN_VELOCITY) {
    return 'close';
  }

  return 'snap-back';
}
