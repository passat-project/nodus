import { useEffect, useState } from 'react';

/** Настройки поведения `useDebouncedValue`. */
export interface DebouncedValueOptions {
  /**
   * Мгновенно сбрасывает дебаунсированное значение (без таймера), когда
   * текущее `value` — пустая строка (`''`) или `null`/`undefined`.
   * Не позволяет старому поисковому запросу «всплыть» при быстром
   * «очистил/закрыл → сразу начал печатать новое слово быстрее задержки» (#1264).
   */
  immediateWhenEmpty?: boolean;
}

/** Признак пустого значения для немедленного сброса дебаунса. */
function isEmptyDebouncedValue(value: unknown): boolean {
  return value === '' || value === null || value === undefined;
}

/** Значение с задержкой (ввод в поиск → запрос): сервер не дёргается на
 *  каждую букву. Первое значение отдаётся сразу — задержка только на
 *  изменениях после монтирования. */
export function useDebouncedValue<T>(value: T, delayMs = 250, options?: DebouncedValueOptions): T {
  const [debounced, setDebounced] = useState(value);
  const immediateEmpty = Boolean(options?.immediateWhenEmpty) && isEmptyDebouncedValue(value);

  // Синхронный сброс состояния во время рендера (канон React 19 — без ref-мутаций):
  // при очистке/закрытии старое значение исчезает немедленно.
  if (immediateEmpty && !Object.is(debounced, value)) {
    setDebounced(value);
  }

  useEffect(() => {
    if (Object.is(value, debounced)) return;
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
    // debounced в зависимостях: после срабатывания таймера эффект не
    // перезапускается на то же значение (иначе таймер живёт вечно).
  }, [value, delayMs, debounced]);

  return immediateEmpty ? value : debounced;
}
