/** Токен DI для координатора приоритета интерактивного Умного поиска над фоновым бэкфиллом на GPU (#1262). */
export const AI_SEARCH_PRIORITY_GATE = Symbol('AI_SEARCH_PRIORITY_GATE');

/** Токен DI для интерактивных таймаутов конвейера Умного поиска (`Ctrl+K`, #1262). */
export const AI_SEARCH_TIMEOUTS = Symbol('AI_SEARCH_TIMEOUTS');

/**
 * Внутренний HTTP-заголовок понижения приоритета GPU для вызовов `GET /api/v1/search`
 * из ИИ-ассистента (#1386): позволяет только понизить приоритет (`user → assistant`),
 * никогда не повышает его и безопасен с точки зрения доступа.
 */
export const AI_SEARCH_PRIORITY_HEADER = 'x-nodus-search-priority';

/**
 * Уровень интерактивного приоритета доступа к локальной GPU (#1386):
 * - `'user'` (высший) — живой поиск сотрудника (`Ctrl+K` / поиск по порталу);
 * - `'assistant'` (средний) — `tools.search` и RAG-поиск ассистента (уступает `user`, обгоняет `background`).
 */
export type AiSearchInteractivePriority = 'user' | 'assistant';

/** Опции интерактивного запуска под шлюзом приоритета GPU (#1262, #1264, #1386). */
export interface RunInteractiveOptions<T> {
  /** Приоритет интерактивного вызова (по умолчанию `'user'`). */
  priority?: AiSearchInteractivePriority;
  /** Сигнал отмены ожидания в очереди приоритетов (для `'assistant'` за активным `'user'`). */
  signal?: AbortSignal;
  /** Возвращает `true`, если после данного результата нужен защитный cooldown (по умолчанию `true` для `'user'`, `false` для `'assistant'`). */
  shouldCooldown?: (result: T) => boolean;
}

/**
 * Координатор трёхступенчатого приоритета доступа к локальной GPU (#1262, #1386):
 * 1. `INTERACTIVE_USER` (`priority: 'user'`) — живой поиск сотрудников (`Ctrl+K`), высший приоритет + cooldown;
 * 2. `INTERACTIVE_ASSISTANT` (`priority: 'assistant'`) — `tools.search` и RAG ассистента: ждёт завершения
 *    активного `user`-поиска, но строго обгоняет фоновую векторизацию;
 * 3. `BACKGROUND` (`waitForBackgroundTurn`) — фоновая векторизация и прогрев каталога инструментов.
 */
export interface AiSearchPriorityGatePort {
  /** Выполняет интерактивный конвейер под приоритетным флагом (`user` > `assistant` > `background`). */
  runInteractive<T>(work: () => Promise<T>, opts?: RunInteractiveOptions<T>): Promise<T>;
  /** Приостанавливает фоновый шаг до освобождения интерактивного контура (уважает `AbortSignal`). */
  waitForBackgroundTurn(signal?: AbortSignal): Promise<void>;
  /** Возвращает `true`, если активен интерактивный запрос (`user` или `assistant`) или ещё идёт окно cooldown. */
  isInteractiveBusy(): boolean;
}

/** Настраиваемые интерактивные таймауты конвейера `SearchSemanticService` и `tools.search` (мс). */
export interface AiSearchTimeouts {
  /** Таймаут вычисления вектора запроса (`embedQuery`) в горячем пути (мс). */
  readonly embedQueryTimeoutMs: number;
  /** Таймаут кросс-энкодера (`rerank`) в горячем пути (мс). */
  readonly rerankTimeoutMs: number;
}
