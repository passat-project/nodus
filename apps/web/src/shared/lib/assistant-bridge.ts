/**
 * Порт-адаптер открытия ИИ-ассистента с предзаполненным вопросом из
 * `shared`/других фич (например, кнопка «Спросить ИИ по найденному» в окне
 * `Ctrl+K`, #1253). Соблюдает инвариант I6 (фичи не импортируют друг друга):
 * порт объявлен в `shared/lib`, реализацию регистрирует фича ассистента при
 * старте оболочки (`useAssistantHotkey`). До регистрации — `false` / no-op.
 */
let opener: ((prompt: string) => void) | null = null;

/** Регистрирует обработчик открытия ассистента и возвращает функцию отписки. */
export function registerAssistantBridge(fn: (prompt: string) => void): () => void {
  opener = fn;
  return () => {
    if (opener === fn) opener = null;
  };
}

/** Возвращает `true`, если модуль ИИ-ассистента включён и зарегистрирован. */
export function isAssistantBridgeReady(): boolean {
  return opener !== null;
}

/** Открывает панель ИИ-ассистента с переданным текстом вопроса. */
export function openAssistantWithQueryViaBridge(prompt: string): boolean {
  if (!opener) return false;
  opener(prompt);
  return true;
}
