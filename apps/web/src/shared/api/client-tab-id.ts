/** Имя HTTP-заголовка с уникальным идентификатором текущей вкладки браузера (#1967). */
export const CLIENT_TAB_ID_HEADER = 'X-Nodus-Tab-Id';

/** Уникальный идентификатор текущей вкладки браузера в памяти (не разделяется между вкладками). */
let currentTabId: string | null = null;

/** Генерирует безопасный компактный идентификатор вкладки даже при отсутствии `crypto.randomUUID`. */
function generateTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Возвращает стабильный идентификатор текущей вкладки браузера на весь её
 * жизненный цикл (#1967): передаётся в заголовке `X-Nodus-Tab-Id` на мутациях,
 * чтобы сервер возвращал его в `RealtimeEnvelope.originTabId` и WS-дедупликация
 * гасила только эхо текущей вкладки, не глуша одновременные правки соседней вкладки.
 */
export function getClientTabId(): string {
  if (currentTabId === null) {
    currentTabId = generateTabId();
  }
  return currentTabId;
}

/** Переопределение или сброс идентификатора вкладки для unit-тестов (#1967). */
export function setClientTabIdForTests(nextId: string | null): void {
  currentTabId = nextId;
}
