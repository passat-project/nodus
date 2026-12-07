import { create } from 'zustand';

import { isDesktopShell } from '../desktop/desktop-bridge.js';

/** Событие браузера Chromium/Android для отложенной установки PWA. */
export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt: () => Promise<void>;
}

/** Ключ хранения времени скрытия баннера установки PWA. */
const DISMISS_STORAGE_KEY = 'nodus-pwa-install-dismissed-v1';

/** Срок скрытия ненавязчивого баннера (7 дней в мс); кнопка в «Меню» остаётся доступной. */
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Определяет, запущен ли портал как установленное PWA (без адресной строки).
 * Сначала проверяется `navigator.standalone === true` (фикс WebKit bug 264218 на iOS,
 * где `display: standalone` может совпадать с `fullscreen`), затем стандартный media query.
 */
export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia === 'function') {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches
    );
  }
  return false;
}

/**
 * Определяет устройства iOS / iPadOS (включая iPad с desktop-UA).
 */
export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

/** Читает признак, скрывал ли пользователь баннер установки недавно. */
function readBannerDismissed(): boolean {
  try {
    const raw = localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

interface PwaInstallState {
  /** Захваченное событие установки Chromium/Android. */
  deferredPrompt: BeforeInstallPromptEvent | null;
  /** Приложение уже запущено в режиме standalone PWA (или установлено в этой сессии). */
  installed: boolean;
  /** Пользователь недавно закрыл всплывающий баннер. */
  bannerDismissed: boolean;
  /** Открыта ли пошаговая инструкция установки для iOS. */
  iosGuideOpen: boolean;
  setDeferredPrompt: (event: BeforeInstallPromptEvent | null) => void;
  markInstalled: () => void;
  dismissBanner: () => void;
  setIosGuideOpen: (open: boolean) => void;
  /** Запускает нативный диалог установки Android или открывает инструкцию iOS. */
  triggerInstall: () => Promise<'accepted' | 'dismissed' | 'ios-guide' | 'unavailable'>;
}

/**
 * Стор установки PWA (#1283): перехватывает `beforeinstallprompt` (Android/Chrome),
 * отслеживает `appinstalled` и предоставляет iOS-инструкцию для Safari.
 */
export const usePwaInstallStore = create<PwaInstallState>((set, get) => ({
  deferredPrompt: null,
  installed: isStandalonePwa(),
  bannerDismissed: readBannerDismissed(),
  iosGuideOpen: false,

  setDeferredPrompt: (event) => set({ deferredPrompt: event }),

  markInstalled: () => set({ installed: true, deferredPrompt: null, iosGuideOpen: false }),

  dismissBanner: () => {
    try {
      localStorage.setItem(DISMISS_STORAGE_KEY, String(Date.now()));
    } catch {
      /* игнорируем приватный режим браузера */
    }
    set({ bannerDismissed: true });
  },

  setIosGuideOpen: (open) => set({ iosGuideOpen: open }),

  triggerInstall: async () => {
    const { deferredPrompt } = get();
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      set({ deferredPrompt: null });
      if (outcome === 'accepted') {
        set({ installed: true });
      }
      return outcome;
    }
    if (isIosDevice()) {
      set({ iosGuideOpen: true });
      return 'ios-guide';
    }
    return 'unavailable';
  },
}));

let listenersBound = false;

/**
 * Ранняя регистрация слушателей `beforeinstallprompt` и `appinstalled` (вызывается
 * один раз при старте приложения, чтобы не пропустить событие до открытия «Меню»).
 */
export function initPwaInstallListeners(): void {
  if (listenersBound || typeof window === 'undefined' || isDesktopShell()) return;
  listenersBound = true;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    usePwaInstallStore.getState().setDeferredPrompt(event as BeforeInstallPromptEvent);
  });

  window.addEventListener('appinstalled', () => {
    usePwaInstallStore.getState().markInstalled();
  });
}

/**
 * Сбрасывает флаг инициализации (исключительно для unit-тестов).
 */
export function resetPwaInstallForTests(): void {
  listenersBound = false;
  usePwaInstallStore.setState({
    deferredPrompt: null,
    installed: false,
    bannerDismissed: false,
    iosGuideOpen: false,
  });
}
