/**
 * Гибель чанков после пересборки (#88, #1038): старая вкладка грузит
 * dynamic import с хэшем, которого на сервере уже нет (404) — раздел «не
 * открывается». Семантика одного reload'а (против цикла перезагрузок):
 * первый неуспех — reload страницы за сессионный флаг (после выкатки
 * index.html уже ссылается на свежие чанки), успешная загрузка флаг
 * снимает, повторный неуспех — честная ошибка вызывающему.
 *
 * Потребители: `pageLoader` роутера (ошибки импорта страниц) и слушатель
 * `vite:preloadError` в точке входа (провалы modulepreload вне роутера);
 * общий флаг делает их идемпотентными — кто первый заметил, тот и
 * перезагружает, второй вызов цикла не создаёт.
 */
import { safeSessionGet, safeSessionRemove, safeSessionSet } from '../shared/lib/safe-storage.js';

const CHUNK_RELOAD_KEY = 'nodus-chunk-reload';

/**
 * In-memory признак того, что текущий документ уже инициировал перезагрузку
 * (W16-01): повторные вызовы `reloadOnceOnChunkError()` в том же тике (например,
 * из `pageLoader` следом за `vite:preloadError` или на втором провале CSS-прелоада)
 * возвращают `true` и НЕ удаляют ключ `sessionStorage`, исключая бесконечный цикл.
 */
let reloadTriggered = false;

/**
 * Признак исчерпанной попытки перезагрузки в текущем документе (W16-01):
 * если после reload ключ `sessionStorage` уже был `'1'` и снят первым обработчиком
 * (`vite:preloadError`), следом идущий `pageLoader.enter()` в этом же документе не
 * должен запускать второй цикл перезагрузок. Сбрасывается при успешной загрузке чанка.
 */
let reloadExhausted = false;

/**
 * Глубина активных фоновых предзагрузок (прогрев модулей / hover `preload`):
 * пока счётчик > 0, `vite:preloadError` не вызывает `reload()`, чтобы обновление
 * на сервере не сбрасывало несохранённый ввод пользователя под руками (W16-01).
 */
let backgroundPreloadDepth = 0;

/** Успешная загрузка чанка: цепочка «ошибка → reload → успех» завершена. */
export function markChunkLoaded(): void {
  reloadTriggered = false;
  reloadExhausted = false;
  safeSessionRemove(CHUNK_RELOAD_KEY);
}

/** Сбрасывает in-memory состояние модуля (исключительно для изоляции unit-тестов). */
export function resetChunkReloadState(): void {
  reloadTriggered = false;
  reloadExhausted = false;
  backgroundPreloadDepth = 0;
}

/** Выполняет фоновую предзагрузку чанка без запуска глобального reload на `vite:preloadError`. */
export async function withBackgroundPreload<T>(loader: () => Promise<T>): Promise<T> {
  backgroundPreloadDepth += 1;
  try {
    return await loader();
  } finally {
    backgroundPreloadDepth = Math.max(0, backgroundPreloadDepth - 1);
  }
}

/** Активна ли сейчас фоновая предзагрузка/прогрев чанка. */
export function isBackgroundPreloadActive(): boolean {
  return backgroundPreloadDepth > 0;
}

/**
 * Ошибка загрузки чанка: перезагрузить страницу ОДИН раз за сессию.
 * - Если reload уже запущен в текущем документе — возвращает `true` без повторного
 *   вызова `reload()` и без удаления ключа в `sessionStorage`.
 * - Если `sessionStorage` недоступен/переполнен и флаг не записался — reload не
 *   запускается (защита от бесконечного цикла в приватном режиме).
 * - Повторный неуспех после перезагрузки (сервер реально недоступен) — reload не
 *   запускаем, флаг снимаем (следующая навигация начинает цикл заново), решение за
 *   вызывающим — показать честную ошибку.
 *
 * @param reload действие перезагрузки (параметр — точка подмены в тестах:
 *   `window.location` в jsdom LegacyUnforgeable, spyOn невозможен).
 * @returns true — reload запущен (вызывающему остаётся не резолвить
 *   обещание, чтобы Suspense не мигнул ошибкой до навигации).
 */
export function reloadOnceOnChunkError(
  reload: () => void = () => window.location.reload(),
): boolean {
  if (reloadTriggered) {
    return true;
  }
  if (reloadExhausted) {
    return false;
  }
  if (safeSessionGet(CHUNK_RELOAD_KEY) === '1') {
    reloadExhausted = true;
    safeSessionRemove(CHUNK_RELOAD_KEY);
    return false;
  }
  safeSessionSet(CHUNK_RELOAD_KEY, '1');
  if (safeSessionGet(CHUNK_RELOAD_KEY) !== '1') {
    return false;
  }
  reloadTriggered = true;
  reload();
  return true;
}

/**
 * Глобальный слушатель `vite:preloadError` (точка входа main.tsx): Vite
 * эмитит событие на window при провале modulepreload/dynamic import
 * (доки: https://vite.dev/guide/build#vitepreloaderror).
 * Во время фонового прогрева/hover-прелоада перезагрузку не запускаем;
 * `event.preventDefault()` вызываем только когда reload действительно запущен —
 * иначе Vite резолвит `import()` в `undefined` вместо проброса исходной ошибки.
 */
export function initPreloadErrorReload(
  reload: () => void = () => window.location.reload(),
): () => void {
  const onPreloadError = (event: Event): void => {
    if (isBackgroundPreloadActive()) {
      return;
    }
    if (reloadOnceOnChunkError(reload)) {
      event.preventDefault();
    }
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
  };
}
