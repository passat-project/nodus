/**
 * Координатор глубины мобильного стека навигации (#1619):
 * - держит единую глубину записей `history` поверх корневого якоря `nodusExitGuard`
 *   (карточки стека, открытые чаты/проекты/обсуждения, шторки, поиск, ассистент,
 *   подразделы из «Меню»);
 * - при переключении корневой вкладки в `MobileBottomNav` откатывает накопленную
 *   глубину предыдущего раздела одним `history.go(-depth)` и затем выполняет
 *   `replace`-переход на новый корень — в истории браузера не копится лента из
 *   десятков переходов между главными разделами;
 * - предоставляет флаг `isResettingMobileStack()`, чтобы обработчики слоёв
 *   (ассистент, шторки) не делали параллельных `history.back()` во время сброса.
 */

export interface MobileHistoryLike {
  readonly location: {
    href: string;
    state: {
      key?: string;
      nodusExitRoot?: boolean;
      nodusExitGuard?: boolean;
      nodusOverlay?: boolean;
      nodusProjectDrill?: boolean;
      nodusProjectDrillDepth?: number;
    };
  };
  push: (href: string, state?: Record<string, unknown>) => void;
  flush: () => void;
  go?: (delta: number) => void;
  back: () => void;
  subscribe: (
    cb: (arg: {
      location: {
        href: string;
        state: {
          key?: string;
          nodusExitRoot?: boolean;
          nodusExitGuard?: boolean;
          nodusOverlay?: boolean;
          nodusProjectDrill?: boolean;
          nodusProjectDrillDepth?: number;
        };
      };
      action: { type: string };
    }) => void,
  ) => () => void;
}

/** Страховочный таймаут (мс) на случай, если браузер не доставит `popstate` после `history.go(-depth)`. */
const RESET_FALLBACK_TIMEOUT_MS = 140;

let activeHistory: MobileHistoryLike | null = null;
let stackDepth = 0;
let trailKeys: string[] = [];
let resetting = false;
let pendingReplace: (() => void) | null = null;
let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

function clearFallbackTimer(): void {
  if (fallbackTimer !== null) {
    clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
}

/**
 * Снимает флаги корневого якоря (`nodusExitGuard` / `nodusExitRoot`), оверлея
 * (`nodusOverlay` / `nodusOverlayDepth`) и служебные идентификаторы прошлой записи
 * истории (`key`, `__TSR_index`) при пуше дочерних слоёв (карточек, поиска, ассистента,
 * чата, проекта, подслоёв), чтобы асинхронно закрывающийся оверлей не просачивался в
 * следующую запись стека, а `useMobileLayerHistory` выставлял свои флаги явно поверх.
 */
export function stripExitGuardFlags<T extends object>(
  state: T | undefined | null,
): T & {
  nodusExitGuard?: undefined;
  nodusExitRoot?: undefined;
  nodusOverlay?: undefined;
  nodusOverlayDepth?: undefined;
} {
  const copy = { ...(state ?? ({} as T)) } as Record<string, unknown>;
  delete copy.nodusExitGuard;
  delete copy.nodusExitRoot;
  delete copy.nodusOverlay;
  delete copy.nodusOverlayDepth;
  delete copy.key;
  delete copy.__TSR_index;
  return copy as T & {
    nodusExitGuard?: undefined;
    nodusExitRoot?: undefined;
    nodusOverlay?: undefined;
    nodusOverlayDepth?: undefined;
  };
}

/** Регистрирует активную историю мобильной оболочки (вызывается из `useMobileExitGuard`). */
export function attachMobileHistory(history: MobileHistoryLike): () => void {
  activeHistory = history;
  stackDepth = 0;
  trailKeys = [];
  resetting = false;
  pendingReplace = null;
  clearFallbackTimer();

  return () => {
    if (activeHistory === history) {
      activeHistory = null;
      stackDepth = 0;
      trailKeys = [];
      resetting = false;
      pendingReplace = null;
      clearFallbackTimer();
    }
  };
}

/** Отмечает, что корневой якорь `nodusExitGuard` установлен на глубине 0. */
export function markMobileStackRoot(): void {
  stackDepth = 0;
  trailKeys = [];
}

/** Учитывает новую запись `PUSH` поверх корневого экрана. */
export function recordMobileStackPush(key?: string): void {
  stackDepth += 1;
  if (key) {
    trailKeys.push(key);
  }
}

/**
 * Синхронизирует глубину после `BACK` / `GO`.
 * Возвращает `true`, если откат был частью планового сброса стека при смене корневой вкладки
 * (в этом случае обработчик `useMobileExitGuard` не показывает тост выхода).
 */
export function recordMobileStackPop(state: {
  key?: string;
  nodusExitGuard?: boolean;
  nodusExitRoot?: boolean;
}): boolean {
  if (state.nodusExitGuard || state.nodusExitRoot) {
    stackDepth = 0;
    trailKeys = [];
  } else if (state.key) {
    const idx = trailKeys.lastIndexOf(state.key);
    if (idx >= 0) {
      stackDepth = idx + 1;
      trailKeys = trailKeys.slice(0, idx + 1);
    } else {
      stackDepth = Math.max(0, stackDepth - 1);
      if (trailKeys.length > stackDepth) trailKeys = trailKeys.slice(0, stackDepth);
    }
  } else {
    stackDepth = Math.max(0, stackDepth - 1);
  }

  if (!resetting) return false;

  if (stackDepth === 0 || state.nodusExitGuard) {
    const run = pendingReplace;
    pendingReplace = null;
    resetting = false;
    clearFallbackTimer();
    if (run) run();
  }
  return true;
}

/** Возвращает активную историю мобильной оболочки (или `null` вне мобильного `AppShell`). */
export function getActiveMobileHistory(): MobileHistoryLike | null {
  return activeHistory;
}

/** Текущая глубина стека поверх корневого экрана раздела. */
export function getMobileStackDepth(): number {
  return stackDepth;
}

/** Идёт ли сейчас откат стека при переключении корневой вкладки нижней навигации. */
export function isResettingMobileStack(): boolean {
  return resetting;
}

/**
 * Схлопывает накопленный стек текущего раздела (если глубина > 0) до корневого якоря
 * `nodusExitGuard` и выполняет `replace`-переход на целевую корневую вкладку.
 * На глубине 0 сразу выполняет `runReplace()` без лишнего `history.go`.
 */
export function resetMobileStackAndNavigate(runReplace: () => void): void {
  const history = activeHistory;
  const depth = stackDepth;

  // Если откат стека уже запущен (асинхронный popstate ещё в пути), просто подменяем
  // целевую вкладку и НЕ ставим в очередь второй `history.go(-depth)`, чтобы не пробить корень.
  if (resetting) {
    pendingReplace = runReplace;
    return;
  }

  if (!history || depth <= 0) {
    runReplace();
    return;
  }

  clearFallbackTimer();
  resetting = true;
  pendingReplace = runReplace;

  fallbackTimer = setTimeout(() => {
    fallbackTimer = null;
    if (!resetting) return;
    const run = pendingReplace;
    pendingReplace = null;
    resetting = false;
    stackDepth = 0;
    trailKeys = [];
    if (run) run();
  }, RESET_FALLBACK_TIMEOUT_MS);

  if (depth === 1 || typeof history.go !== 'function') {
    history.back();
  } else {
    history.go(-depth);
  }
}
