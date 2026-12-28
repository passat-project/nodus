/**
 * Лёгкий мост запуска таймера с автопереводом в «В работе» (#1974).
 * Живёт в `shared/tasks/`, чтобы общие компоненты (`TaskQuickTimerChip`,
 * `BoardTaskCard`) не нарушали границу слоёв I6 и не импортировали
 * `features/tasks` напрямую. Глобальный хост (`TimerStartTransitionHost`)
 * регистрирует обработчик при монтировании оболочки портала.
 */

/** Минимальные данные задачи для умного старта таймера (с проверкой стадии). */
export interface SmartTimerStartTask {
  id: string;
  number: number;
  title: string;
  stageSystemState?: string;
}

/** Обработчик умного старта таймера (проверка стадии → автоперевод → старт). */
export type SmartTimerStartHandler = (task: SmartTimerStartTask) => void | Promise<void>;

let activeHandler: SmartTimerStartHandler | null = null;

/** Регистрирует глобальный обработчик умного старта таймера и возвращает отписку. */
export function registerTimerStartHandler(handler: SmartTimerStartHandler): () => void {
  activeHandler = handler;
  return () => {
    if (activeHandler === handler) {
      activeHandler = null;
    }
  };
}

/**
 * Передаёт запрос старта таймера глобальному хосту.
 * Возвращает `true`, если хост зарегистрирован и принял запрос; `false` —
 * в изолированных тестах без оболочки (вызывающий делает прямой `POST /timer/start`).
 */
export function dispatchSmartTimerStart(task: SmartTimerStartTask): boolean {
  if (!activeHandler) return false;
  void activeHandler(task);
  return true;
}

/**
 * Возвращает `true` для стадий, где живой таймер всегда запрещён и не может быть
 * запущен даже через автоперевод («На проверке» и «Закрыта», #1974).
 * Ручной ввод времени при этом остаётся доступен во всех стадиях.
 */
export function isTimerStartBlockedState(systemState: string | null | undefined): boolean {
  return systemState === 'done' || systemState === 'closed';
}
