import { getApiMockConfig } from '../api/api-mock-config.js';
import { markPushOpenInteraction } from '../attention/attention-store.js';
import { isDesktopShell } from '../desktop/desktop-bridge.js';
import { registerSessionReset } from '../session-reset.js';

/** Префиксы Web Push тегов сущностей (согласовано с `web-push-payload.ts`, #1624). */
const ENTITY_PUSH_TAG_PREFIXES = [
  'chat:',
  'task:',
  'letter:',
  'project:',
  'calendar_event:',
  'resource_booking:',
  'absence:',
  'workflow:',
] as const;

/** Обновление SW не чаще раза в 5 минут при возврате в приложение (#1325). */
const UPDATE_THROTTLE_MS = 5 * 60 * 1000;
/** Сколько ждать активации нового SW перед перезагрузкой. */
const REFRESH_TIMEOUT_MS = 3_000;

let registration: ServiceWorkerRegistration | null = null;
let lastUpdateAt = 0;
let listenersBound = false;
let loadHandler: (() => void) | null = null;
let visibilityHandler: (() => void) | null = null;
let swMessageHandler: ((event: MessageEvent) => void) | null = null;

/** Только для тестов: сбросить сохранённую регистрацию, троттлинг и слушатели. */
export function resetPwaServiceWorkerForTests(): void {
  if (loadHandler) {
    window.removeEventListener('load', loadHandler);
    loadHandler = null;
  }
  if (visibilityHandler) {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
  if (swMessageHandler && 'serviceWorker' in navigator) {
    navigator.serviceWorker.removeEventListener('message', swMessageHandler);
    swMessageHandler = null;
  }
  listenersBound = false;
  registration = null;
  lastUpdateAt = 0;
}

/**
 * Регистрирует PWA Service Worker `/sw.js` (#1283) с обходом HTTP-кэша и
 * проверкой обновлений при возврате в приложение (#1325): кэширующий прокси
 * не должен задерживать новую версию SW. Идемпотентна.
 */
export function registerPwaServiceWorker(): void {
  if (!import.meta.env.PROD || getApiMockConfig().enabled || isDesktopShell()) return;
  if (!('serviceWorker' in navigator) || listenersBound) return;
  listenersBound = true;

  const registerNow = () => {
    loadHandler = null;
    void navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        registration = reg;
      })
      .catch(() => undefined);
  };

  if (document.readyState === 'complete') {
    registerNow();
  } else {
    loadHandler = registerNow;
    window.addEventListener('load', registerNow, { once: true });
  }

  visibilityHandler = () => {
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastUpdateAt < UPDATE_THROTTLE_MS) return;
    lastUpdateAt = now;
    void currentRegistration().then((reg) => reg?.update().catch(() => undefined));
  };
  document.addEventListener('visibilitychange', visibilityHandler);

  // Сообщение `PUSH_OPENED` из `sw.js` при тапе на пуш (#1624): фиксируем
  // осознанное взаимодействие, чтобы сразу ушла квитанция `POST /read`.
  swMessageHandler = (event: MessageEvent) => {
    const data = event.data as { type?: unknown } | null;
    if (data && data.type === 'PUSH_OPENED') {
      markPushOpenInteraction();
    }
  };
  navigator.serviceWorker.addEventListener('message', swMessageHandler);
}

/**
 * Оппортунистически закрывает системные уведомления живого PWA по точному
 * списку тегов или по `sourceId` (все префиксы сущностей из `web-push-payload.ts`, #1624).
 * В десктоп-оболочке и при отсутствии активного SW — безопасный no-op.
 */
export function dismissPwaNotifications(tagsOrSourceId: string | readonly string[]): void {
  if (isDesktopShell() || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  const tags =
    typeof tagsOrSourceId === 'string'
      ? ENTITY_PUSH_TAG_PREFIXES.map((prefix) => `${prefix}${tagsOrSourceId}`)
      : [...tagsOrSourceId];
  if (tags.length === 0) return;
  const controller = navigator.serviceWorker.controller;
  if (controller) {
    try {
      controller.postMessage({ type: 'DISMISS_NOTIFICATIONS', tags });
      return;
    } catch {
      // Fallback через активную регистрацию ниже.
    }
  }
  void currentRegistration().then((reg) => {
    try {
      reg?.active?.postMessage({ type: 'DISMISS_NOTIFICATIONS', tags });
    } catch {
      // ignore
    }
  });
}
/**
 * Закрывает ВСЕ системные уведомления портала в шторке ОС при выходе или смене
 * аккаунта, чтобы на общем устройстве следующий сотрудник не видел чужие пуши (W16-23).
 */
export function dismissAllPwaNotifications(): void {
  if (isDesktopShell() || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  const controller = navigator.serviceWorker.controller;
  if (controller) {
    try {
      controller.postMessage({ type: 'DISMISS_ALL_NOTIFICATIONS' });
      return;
    } catch {
      // Fallback через активную регистрацию ниже.
    }
  }
  void currentRegistration().then((reg) => {
    try {
      reg?.active?.postMessage({ type: 'DISMISS_ALL_NOTIFICATIONS' });
    } catch {
      // ignore
    }
  });
}

registerSessionReset(() => {
  dismissAllPwaNotifications();
});

/** Текущая регистрация SW (сохранённая при регистрации или найденная по scope). */
async function currentRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  if (registration) return registration;
  try {
    registration = (await navigator.serviceWorker.getRegistration('/')) ?? null;
  } catch {
    registration = null;
  }
  return registration;
}

/**
 * Ручное обновление установленного PWA (#1325): проверить SW, дождаться
 * активации новой версии (с таймаутом) и перезагрузить страницу. Без SW —
 * обычная перезагрузка.
 */
export async function refreshPwa(): Promise<void> {
  const reg = await currentRegistration();
  if (reg) {
    try {
      await reg.update();
      // Нет нового воркера — сразу перезагружаем; иначе ждём активации.
      if (!reg.waiting && !reg.installing) {
        window.location.reload();
        return;
      }
      reg.waiting?.postMessage({ type: 'SKIP_WAITING' });
      await waitForController();
    } catch {
      // Сеть/браузер не дали обновить SW — перезагрузка всё равно подтянет HTML.
    }
  }
  window.location.reload();
}

function waitForController(): Promise<void> {
  if (!('serviceWorker' in navigator)) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      navigator.serviceWorker.removeEventListener('controllerchange', finish);
      resolve();
    };
    navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true });
    setTimeout(finish, REFRESH_TIMEOUT_MS);
  });
}
