import { prefetchReportsWorkspace } from '../../features/reports/api/reports-prefetch.js';
import { prefetchTasksBoard } from '../../features/tasks/api/tasks-board-prefetch.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { calendarAvailableForModules } from '../../shared/api/calendar-available.js';
import { browserAllowsWarmup } from '../../shared/lib/network-warmup.js';
import { queryClient } from '../../shared/lib/query-client.js';
import { preloadRichTextEditor } from '../../shared/rich-text/rich-text-editor.js';
import { registerSessionReset } from '../../shared/session-reset.js';
import { withBackgroundPreload } from '../chunk-reload.js';
import { PAGE_IMPORTS, type PageImportKey } from '../page-imports.js';
import { useUiPrefsStore } from '../../shared/preferences/ui-prefs-store.js';
import { RAIL_MODULES, type NavModuleDef } from './nav-registry.js';
import { resolveHidden, resolveOrder } from './ui-prefs.js';

export { browserAllowsWarmup, networkAllowsWarmup } from '../../shared/lib/network-warmup.js';

/**
 * Фоновый прогрев разделов (#1051). Страница раздела — отдельный чанк, и
 * ПЕРВЫЙ после обновления страницы заход в каждый раздел ждал его загрузки и
 * разбора. Оболочка после входа в свободное время (по одному,
 * `requestIdleCallback`) грузит чанки видимых модулей рейки в личном порядке,
 * последним — движок PDF (письма открываются PDF-копией): клик по разделу и
 * первый документ больше не ждут сети.
 *
 * Границы. Экономия трафика (Data Saver, сети 2G) — чанки придут по клику.
 * Ошибка импорта глотается: после выкатки старый чанк даёт 404, и фоновый
 * прогрев не должен перезагружать страницу под руками — при реальном входе в
 * раздел это делает штатный guard роутера.
 */

export type WarmupKey = PageImportKey | 'rich-text' | 'pdf';

/** Движок PDF — отдельный чанк (`shared/files/file-viewer-body.ts`). */
const PDF_VIEWER_IMPORT = () => import('../../shared/files/pdf-viewer.js');

/** Пауза до первого чанка: стартовые запросы открытого раздела идут без
 *  конкуренции за канал. */
const FIRST_DELAY_MS = 1_500;
/** Запрос отменяется не позже: простоя может не быть под непрерывным вводом. */
const IDLE_TIMEOUT_MS = 4_000;

export interface WarmupEnv {
  /** Следующий свободный момент браузера. */
  idle: () => Promise<void>;
  /** Трафик не экономят и сеть не медленная. */
  allowed: () => boolean;
  /** Загрузить чанк; отказ — наружу (глотает прогрев). */
  load: (key: WarmupKey) => Promise<unknown>;
  /** Данные раздела в кэш — после чанка; не заданы — ничего. */
  data?: (key: WarmupKey) => Promise<unknown>;
}

/** Что грузить: страницы видимых и включённых модулей в личном порядке, затем редактор и PDF. */
export function warmupPlan(
  navOrder?: string[],
  navHidden?: string[],
  activeModules?: readonly string[],
): WarmupKey[] {
  const enabledModules = RAIL_MODULES.filter((m) => !m.enabled || m.enabled(activeModules));
  const ids = enabledModules.map((m: NavModuleDef) => m.id);
  const pages = resolveOrder(ids, navOrder)
    .filter((id) => !resolveHidden(ids, navHidden).includes(id))
    .map((id) => enabledModules.find((m) => m.id === id)?.page)
    .filter((page): page is PageImportKey => Boolean(page));
  return [...new Set<WarmupKey>([...pages, 'rich-text', 'pdf'])];
}

/** Эпоха прогрева: инкрементируется при сбросе сессии, чтобы остановить цикл `runModuleWarmup` (W16-23). */
let warmupEpoch = 0;

/** Прогрев по плану: чанк — только в свободный момент, по одному за раз. */
export async function runModuleWarmup(env: WarmupEnv): Promise<void> {
  if (!env.allowed()) return;
  const epoch = warmupEpoch;
  const initialUserId = useAuthStore.getState().user?.id ?? null;
  const { navOrder, navHidden } = useUiPrefsStore.getState().personal;
  const activeModules = useAuthStore.getState().user?.modules;
  const isStale = (): boolean =>
    epoch !== warmupEpoch || (useAuthStore.getState().user?.id ?? null) !== initialUserId;
  for (const key of warmupPlan(navOrder, navHidden, activeModules)) {
    await env.idle();
    if (isStale()) return;
    try {
      await env.load(key);
    } catch {
      /* чанк устарел — перезагрузит guard роутера при реальном входе */
    }
    if (isStale()) return;
    // Данные раздела грузятся и при устаревшем чанке: страница следующей
    // сборки возьмёт их из кэша. Отказ глотается — страница спросит сама.
    await env.data?.(key).catch(() => undefined);
  }
}

/** Данные разделов, которые стоит иметь в кэше до клика: раздел → запросы. */
const DATA_WARMUP: Partial<Record<WarmupKey, () => Promise<unknown>>> = {
  tasks: () => prefetchTasksBoard(queryClient),
  reports: () => prefetchReportsWorkspace(queryClient),
  /** По умолчанию прогреваем только стартовую вкладку и текущее окно (без лишней волны). */
  calendar: () => warmCalendarData({}, { singleWindow: true }),
};

/** Маршрут, наведение и фоновый прогрев используют те же ключи, что открытая вкладка. */
export async function warmCalendarData(
  search: Record<string, unknown> = {},
  options?: { singleWindow?: boolean },
) {
  const user = useAuthStore.getState().user;
  if (
    !user ||
    !browserAllowsWarmup() ||
    !calendarAvailableForModules(user.modules) ||
    search.tab === 'access'
  )
    return;
  const { prefetchCalendarEntry } =
    await import('../../features/calendar/api/calendar-prefetch.js');
  if (user !== useAuthStore.getState().user) return;
  await prefetchCalendarEntry(queryClient, user, search, options);
}

/** Среда браузера: реальная пауза, реальный простой, реальные импорты. */
export function browserEnv(): WarmupEnv {
  let first = true;
  return {
    async idle() {
      if (first) {
        first = false;
        await new Promise((resolve) => setTimeout(resolve, FIRST_DELAY_MS));
      }
      return new Promise<void>((resolve) => {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
        } else {
          setTimeout(resolve, IDLE_TIMEOUT_MS / 8);
        }
      });
    },
    allowed: browserAllowsWarmup,
    load: (key) =>
      withBackgroundPreload<unknown>(() => {
        if (key === 'pdf') return PDF_VIEWER_IMPORT();
        if (key === 'rich-text') return preloadRichTextEditor();
        return PAGE_IMPORTS[key]();
      }),
    data: (key) => DATA_WARMUP[key]?.() ?? Promise.resolve(),
  };
}

let started = false;

/** Запуск из оболочки (один раз за сессию). */
export function startModuleWarmup(): Promise<void> {
  if (started) return Promise.resolve();
  started = true;
  return runModuleWarmup(browserEnv());
}

// Сбрасываем прогрев и останавливаем активный цикл при logout/смене аккаунта (AUD-005, W16-23).
registerSessionReset(() => {
  started = false;
  warmupEpoch += 1;
});
