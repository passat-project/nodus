import '@nodus/ui/globals.css';
import './shared/attention/consume-push-open.js';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app/app';
import { initPreloadErrorReload } from './app/chunk-reload.js';
import { getApiMockConfig } from './shared/api/api-mock-config.js';
import { isDesktopShell } from './shared/desktop/desktop-bridge.js';
import { initPwaInstallListeners } from './shared/lib/pwa-install.js';
import { registerPwaServiceWorker } from './shared/lib/pwa-service-worker.js';
import { startRumReporter } from './shared/lib/rum-reporter.js';

// Старая вкладка сломалась после пересборки (#1038 — расширение guard'а
// роутера #88 на ВСЕ dynamic import'ы): Vite эмитит `vite:preloadError`
// на window при провале modulepreload (доки:
// https://vite.dev/guide/build#vitepreloaderror). Регистрируется ДО
// рендера — успевает поймать и импорты стартового графа.
initPreloadErrorReload();
initPwaInstallListeners();

// Маркер десктопной оболочки Tauri на корне документа: защищает десктопный
// `--ui-scale: 1.25` и CSS-правила даже на узком сплит-окне Windows (#1283).
if (isDesktopShell()) {
  document.documentElement.dataset.desktopShell = 'true';
}

/**
 * Снимает регистрацию ТОЛЬКО `mockServiceWorker.js`, не затрагивая наш PWA `/sw.js`.
 * Внимание: `getRegistration('/mockServiceWorker.js')` по спеке возвращает любую
 * регистрацию со scope `/`, включая `/sw.js`, поэтому сверяем `scriptURL` явно.
 */
async function unregisterMockWorkerOnly(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations
        .filter((reg) => {
          const scriptUrl =
            reg.active?.scriptURL ?? reg.waiting?.scriptURL ?? reg.installing?.scriptURL ?? '';
          return scriptUrl.endsWith('/mockServiceWorker.js');
        })
        .map((reg) => reg.unregister()),
    );
  } catch {
    /* игнорируем среды без прав на ServiceWorker */
  }
}

/** MSW (ADR-0001, #48): воркер стартует ДО рендера, только если есть
 *  мокаемые домены: VITE_API_MOCK=true — демо целиком, список —
 *  покомпонентный режим, false/пусто — живой API без воркера. */
async function enableMocking(): Promise<void> {
  if (!getApiMockConfig().enabled) {
    // Прошлые мок-сборки могли оставить MSW на этом origin — снимаем только его.
    void unregisterMockWorkerOnly();
    registerPwaServiceWorker();
    // Self-hosted RUM (INP / LCP / LoAF → /api/v1/observability/rum, #1432, zero cloud).
    startRumReporter();
    return;
  }
  const { worker } = await import('./app/msw-browser.js');
  // Шумим только по нашим /api/*: посторонние запросы (антивирус, devtools)
  // молча пропускаем — иначе консоль засорена предупреждениями «нет хендлера».
  await worker.start({
    onUnhandledRequest: (req, print) => {
      if (new URL(req.url).pathname.startsWith('/api/')) print.warning();
    },
  });
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('Точка монтирования #root не найдена');
}

// Рендер — В ЛЮБОМ случае: упавший MSW-воркер (не зарегистрировался,
// чанк не загрузился) не должен давать белую страницу — приложение
// поднимется без моков, причина — в консоли.
void enableMocking()
  .catch((error: unknown) => {
    console.error('[nodus] MSW не запустился — приложение стартует без моков', error);
  })
  .then(() => {
    createRoot(container).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
