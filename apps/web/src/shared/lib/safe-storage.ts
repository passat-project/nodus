/**
 * Безопасные операции с `localStorage` и `sessionStorage` (OPS-06):
 * в приватном режиме браузера или при переполнении квоты (`QuotaExceededError`,
 * `SecurityError`) не бросают неперехваченные исключения и не роняют экран.
 */

export function safeLocalGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeLocalSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* квота исчерпана или хранилище недоступно */
  }
}

/** Безопасно удаляет ключ из `localStorage` без исключений в приватном режиме. */
export function safeLocalRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* хранилище недоступно */
  }
}

export function safeSessionGet(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSessionSet(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    /* хранилище недоступно */
  }
}

export function safeSessionRemove(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    /* хранилище недоступно */
  }
}
