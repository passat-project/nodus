import * as React from 'react';

/**
 * Контекст DOM-контейнера для порталов Radix UI (`Dialog`, `Sheet`, `Popover`,
 * `DropdownMenu`, `ContextMenu`, `HoverCard`, `Select`, `Tooltip`) и кастомных
 * `createPortal` (#1992). По умолчанию `null` — порталы рендерятся в `document.body`.
 *
 * В десктоп-оболочке:
 * - вкладочные слои передают `data-tab-portal` (`z-[70] isolate`, ниже `ShellPanel`);
 * - просмотрщик вкладки (`TabViewerKeepAliveHost`) передаёт свой `data-tab-viewer-slot` (`z-[80] isolate`);
 * - глобальные панели и меню шапки передают `data-global-overlay` (`z-[90] isolate`).
 */
const PortalContainerContext = React.createContext<HTMLElement | null>(null);

/** Провайдер DOM-контейнера порталов для области (вкладка, просмотрщик или глобальный слой). */
export function PortalContainerProvider({
  container,
  children,
}: {
  container: HTMLElement | null;
  children: React.ReactNode;
}) {
  return React.createElement(PortalContainerContext.Provider, { value: container }, children);
}

/** Возвращает ближайший контейнер порталов или `undefined` (фоллбэк Radix на `document.body`). */
export function usePortalContainer(): HTMLElement | undefined {
  return React.useContext(PortalContainerContext) ?? undefined;
}

/**
 * Верхняя кромка, под которую не должны заходить порталы этой области:
 * CSS-переменная `--tab-portal-top` на контейнере порталов вкладки/просмотрщика
 * (высота панели безрамочной оболочки, #2035). В браузере и в глобальном слое
 * переменная не задана — 0.
 */
export function portalTopInset(container: HTMLElement | undefined): number {
  if (!container) return 0;
  const raw =
    container.style.getPropertyValue('--tab-portal-top') ||
    (typeof window === 'undefined'
      ? ''
      : window.getComputedStyle(container).getPropertyValue('--tab-portal-top'));
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Возвращает `true`, если портал принадлежит конкретной вкладке (а не глобальному
 * слою `data-global-overlay` и не `document.body`). Используется в `Dialog`/`Sheet`,
 * чтобы клик по полосе вкладок или открытие глобального `Ctrl+K` не закрывали
 * и не блокировали диалог вкладки.
 */
export function isTabScopedPortalContainer(container: HTMLElement | undefined): boolean {
  return container !== undefined && !container.hasAttribute('data-global-overlay');
}

/**
 * Проверяет, принадлежит ли цель события полосе окна (`[data-shell-panel]`) или
 * верхнему глобальному слою (`[data-global-overlay]`, например `Ctrl+K`, колокольчик,
 * меню вкладок).
 */
export function isShellOrGlobalOverlayTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-shell-panel], [data-global-overlay]') !== null
  );
}
