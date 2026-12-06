/** Токен DI для координатора приоритета интерактивного Умного поиска над фоновым бэкфиллом на GPU (#1262). */
export const AI_SEARCH_PRIORITY_GATE = Symbol('AI_SEARCH_PRIORITY_GATE');

/** Токен DI для интерактивных таймаутов конвейера Умного поиска (`Ctrl+K`, #1262). */
export const AI_SEARCH_TIMEOUTS = Symbol('AI_SEARCH_TIMEOUTS');

/**
 * Координатор приоритета доступа к локальной GPU между классами нагрузки (#1262):
 * - `INTERACTIVE` (`Ctrl+K` / `embedQuery` + `rerank`, RAG БЗ) всегда имеет приоритет;
 * - `BACKGROUND` (фоновая векторизация `embedDocuments`) уступает GPU перед каждым микро-батчем,
 *   пока активен интерактивный запрос или не истёк защитный cooldown после него.
 */
/** Опции интерактивного запуска под шлюзом приоритета GPU (#1264). */
export interface RunInteractiveOptions<T> {
  /** Возвращает `true`, если после данного результата нужен защитный cooldown (по умолчанию `true`). */
  shouldCooldown?: (result: T) => boolean;
}

export interface AiSearchPriorityGatePort {
  /** Выполняет интерактивный конвейер под приоритетным флагом с защитным cooldown по завершении. */
  runInteractive<T>(work: () => Promise<T>, opts?: RunInteractiveOptions<T>): Promise<T>;
  /** Приостанавливает фоновый шаг до освобождения интерактивного контура (уважает `AbortSignal`). */
  waitForBackgroundTurn(signal?: AbortSignal): Promise<void>;
  /** Возвращает `true`, если активен интерактивный запрос или ещё идёт окно cooldown. */
  isInteractiveBusy(): boolean;
}

/** Настраиваемые интерактивные таймауты конвейера `SearchSemanticService` (мс). */
export interface AiSearchTimeouts {
  /** Таймаут вычисления вектора запроса (`embedQuery`) в горячем пути `Ctrl+K` (мс). */
  readonly embedQueryTimeoutMs: number;
  /** Таймаут кросс-энкодера (`rerank`) в горячем пути `Ctrl+K` (мс). */
  readonly rerankTimeoutMs: number;
}
