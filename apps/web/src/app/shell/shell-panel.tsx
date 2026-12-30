import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Link,
  Minus,
  RefreshCw,
  Square,
  X,
} from 'lucide-react';
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import {
  DESKTOP_BRIDGE_EVENTS,
  SHELL_PANEL_HEIGHT,
  shellFocusEventSchema,
  ui,
} from '@nodus/contracts';

import {
  desktopCopyText,
  desktopWindowClose,
  desktopWindowIsMaximized,
  desktopWindowMinimize,
  desktopWindowStartDragging,
  desktopWindowToggleMaximize,
  onDesktopEvent,
} from '../../shared/desktop/desktop-bridge.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { useDesktopApp } from '../../shared/desktop/use-desktop-app.js';
import { usePortalUpdateStore } from '../../features/portal-update/model/portal-update-store.js';
import {
  backActiveTab,
  forwardActiveTab,
  getActiveTabFullUrl,
} from '../../shared/lib/active-tab-router.js';
import { requestReloadActivePortalTab } from '../../shared/lib/tab-bridge.js';
import { TabsStrip } from '../../features/portal-tabs/components/tabs-strip.js';
import {
  canBack,
  canForward,
  usePortalTabsStore,
} from '../../features/portal-tabs/model/tabs-store.js';
import { DownloadsPopoverButton } from './downloads-popover.js';
import { LogoIcon } from './logo-icon.js';
import { UpdateCallout } from './update-callout.js';

/** Ленивая загрузка пилюли режима администратора и окна обновления оболочки (#2018). */
const AdminModePill = lazy(() =>
  import('./admin-mode-pill.js').then((module) => ({ default: module.AdminModePill })),
);
const AppUpdateWindow = lazy(() =>
  import('./app-update-window.js').then((module) => ({ default: module.AppUpdateWindow })),
);

/** Тактильный отклик копирования адреса: галочка на полторы секунды. */
const COPY_FEEDBACK_MS = 1500;

/**
 * Геометрия значков панели — отраслевые стандарты (Exa, 25.11): тулбарные
 * иконки 16px → у нас 14px (Chrome: 16, Битрикс компактнее), глифы кнопок
 * окна 12px/ход 1.5 (Win11: кнопки 46×32, глифы 10×10, ход 1). Нативная
 * button вместо shadcn-обёртки: базовые классы Button переживают twMerge —
 * точный контроль геометрии/ховеров только нативным элементом (урок gotcha #888).
 */
const PANEL_BUTTON_CLASS =
  'relative flex size-[1.8rem] items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35';

/** Кнопки окна: широкая зона 46px (3×46=138 — константа якоря слота загрузок
 * в Rust), мягкие углы, тихий hover; закрытие — системный красный Win11
 * (#C42B1C, SystemFillColorCritical) с белым глифом. */
const WINDOW_BUTTON_CLASS =
  'flex h-7 w-[46px] items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground';
/** Закрытие: только свой красный hover, БЕЗ hover:bg-accent в строке класса —
 *  два hover:bg-* разрешаются порядком в CSS-каскаде, не порядком в атрибуте,
 *  и акцент побеждал произвольное значение (поймано computed-стилем). */
const WINDOW_CLOSE_CLASS =
  'flex h-7 w-[46px] items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-[#C42B1C] hover:text-white active:bg-[#B22B26]';

/**
 * Панель безрамочного окна оболочки (ADR-0055, #1038): первая строка окна над
 * мягкой рамой, рисуется страницей ТОЛЬКО внутри оболочки (монтаж и гвард —
 * app-shell). Слева направо: назад/вперёд по ИСТОРИИ АКТИВНОЙ ВКЛАДКИ
 * (стор вкладок фазы C), ⟳ с зелёной точкой обновления портала, копирование
 * адреса · полоса вкладок + остаток ширины — drag-зона окна · «Приложение»
 * со знаком Nodus, «Загрузки» (реестр загрузок оболочки, поповер), кнопки окна.
 */
export function ShellPanel() {
  const isAuthenticated = useAuthStore((s) => s.status === 'authenticated');
  const isAdminModeActive = useAuthStore((s) => Boolean(s.user?.adminModeUntil));
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  // Коллаут обновления портала: после ручного закрытия не показывается
  // до конца сессии — панель живёт с окном, флаг не переживает перезагрузку.
  const [calloutDismissed, setCalloutDismissed] = useState(false);

  return (
    <div
      data-shell-panel
      className="pointer-events-auto relative z-[85] shrink-0 border-b border-border bg-card"
      style={{ height: SHELL_PANEL_HEIGHT }}
    >
      <div className="flex h-full items-center">
        <div className="flex items-center pl-1">
          {isAuthenticated ? <BackForwardButtons /> : null}
          <ReloadButton />
          {isAuthenticated ? <CopyAddressButton /> : null}
        </div>

        {/* Зона вкладок + пустая drag-зона справа: `data-shell-drag-zone` живёт
            ТОЛЬКО на пустом остатке после `TabsStrip` (#1516), чтобы клики по
            вкладкам считались осмысленным вводом (`attention-store`), а перетаскивание
            пустой шапки не пробуждало чтение чата. До входа вкладки скрыты (W15-09). */}
        <div className="flex h-full min-w-0 flex-1">
          {isAuthenticated ? <TabsStrip /> : null}
          <div
            className="h-full min-w-0 flex-1"
            data-shell-drag-zone
            // Счётчик кликов `detail` как в штатной drag-зоне Tauri (#2033):
            // второй клик двойного — разворот/восстановление, а не новый drag.
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              if (event.detail === 2) {
                event.preventDefault();
                desktopWindowToggleMaximize();
                return;
              }
              if (event.detail === 1) desktopWindowStartDragging();
            }}
          />
        </div>

        <div className="flex items-center pr-1">
          {isAuthenticated && isAdminModeActive ? (
            <Suspense fallback={null}>
              <AdminModePill surface="shell" />
            </Suspense>
          ) : null}
          <AppMenuButton onOpen={() => setAppMenuOpen(true)} />
          {isAuthenticated ? <DownloadsPopoverButton /> : null}
          <button
            type="button"
            data-shell-window-control
            aria-label={ui.desktop.panelWindowMinimize}
            title={ui.desktop.panelWindowMinimize}
            className={WINDOW_BUTTON_CLASS}
            onClick={() => void desktopWindowMinimize()}
          >
            <Minus className="size-3" strokeWidth={1.5} />
          </button>
          <MaximizeButton />
          <button
            type="button"
            data-shell-window-control
            aria-label={ui.desktop.panelWindowClose}
            title={ui.desktop.panelWindowClose}
            className={WINDOW_CLOSE_CLASS}
            onClick={() => void desktopWindowClose()}
          >
            <X className="size-3" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {!calloutDismissed ? <UpdateCallout onClose={() => setCalloutDismissed(true)} /> : null}
      {appMenuOpen ? (
        <Suspense fallback={null}>
          <AppUpdateWindow open={appMenuOpen} onOpenChange={setAppMenuOpen} />
        </Suspense>
      ) : null}
    </div>
  );
}

/**
 * ◀▶ истории АКТИВНОЙ вкладки (#1038 фаза C): стор вкладок ведёт свою
 * историю, контроллер применяет намерение навигацией роутера. Селекторы —
 * выведенные boolean: перерисовка только на смене края (rerender-канон).
 */
function BackForwardButtons() {
  const canGoBack = usePortalTabsStore((s) => canBack(s, s.activeId));
  const canGoForward = usePortalTabsStore((s) => canForward(s, s.activeId));
  return (
    <>
      <PanelIconButton
        title={ui.desktop.panelBack}
        disabled={!canGoBack}
        onClick={() => backActiveTab()}
      >
        <ArrowLeft className="size-3.5" strokeWidth={1.75} />
      </PanelIconButton>
      <PanelIconButton
        title={ui.desktop.panelForward}
        disabled={!canGoForward}
        onClick={() => forwardActiveTab()}
      >
        <ArrowRight className="size-3.5" strokeWidth={1.75} />
      </PanelIconButton>
    </>
  );
}

/** Кнопка панели: компактная 28px иконка-кнопка с мягкой заливкой ховера. */
function PanelIconButton({
  title,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & {
  title: string;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-label={title} title={title} className={PANEL_BUTTON_CLASS} {...rest}>
      {children}
    </button>
  );
}

/** ⟳: обновляет активную вкладку; при новой сборке портала (зелёная точка),
 *  Shift/Ctrl или вне авторизованной оболочки — перезагружает весь портал (Р12, #1992). */
function ReloadButton() {
  const updateAvailable = usePortalUpdateStore((s) => s.updateAvailable);
  const activeId = usePortalTabsStore((s) => s.activeId);
  const fullReloadByDefault = updateAvailable || activeId === null;
  return (
    <PanelIconButton
      title={fullReloadByDefault ? ui.desktop.panelReload : ui.desktop.panelReloadTab}
      onClick={(event) => {
        if (fullReloadByDefault || event.shiftKey || event.ctrlKey || event.metaKey) {
          window.location.reload();
          return;
        }
        requestReloadActivePortalTab();
      }}
    >
      <RefreshCw className="size-3.5" strokeWidth={1.75} />
      {updateAvailable && (
        <span className="absolute top-0.5 right-0.5 size-2 rounded-full bg-success" />
      )}
    </PanelIconButton>
  );
}

/** 🔗: адрес активной вкладки в буфер обмена через мост (галочка — отклик на успех). */
function CopyAddressButton() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onCopy = () => {
    // Лимит длины — на стороне моста (desktopCopyText): длинный URL молча
    // не копируется, отклика-галочки нет.
    void desktopCopyText(getActiveTabFullUrl()).then((done) => {
      if (!done) return;
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
    });
  };

  return (
    <PanelIconButton title={ui.desktop.panelCopyAddress} onClick={onCopy}>
      {copied ? (
        <Check className="size-3.5 text-success" strokeWidth={1.75} />
      ) : (
        <Link className="size-3.5" strokeWidth={1.75} />
      )}
    </PanelIconButton>
  );
}

/**
 * □/❐: id зафиксирован контрактом — snap-плагин оболочки навешивает на него
 * нативный HTMAXBUTTON-оверлей (Win11 Snap Layouts): пока оверлей жив, КЛИК
 * съедает он (наш onClick молчит); если оверлей не прикрепился/умер (жизнь
 * страницы портала) — работает onClick-фолбэк, кнопка не мертва (#1038,
 * правка владельца). Состояние иконки: mount + shell-focus + resize
 * (resize дергается при развороте/восстановлении окна).
 */
function MaximizeButton() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let alive = true;
    const pull = () => {
      void desktopWindowIsMaximized().then((value) => {
        if (alive && value !== null) setMaximized(value);
      });
    };
    pull();
    window.addEventListener('resize', pull);
    const unsubscribe = onDesktopEvent(
      DESKTOP_BRIDGE_EVENTS.shellFocus,
      shellFocusEventSchema,
      pull,
    );
    return () => {
      alive = false;
      window.removeEventListener('resize', pull);
      unsubscribe();
    };
  }, []);
  const label = maximized ? ui.desktop.panelWindowRestore : ui.desktop.panelWindowMaximize;
  return (
    <button
      type="button"
      id="portal-window-maximize"
      data-shell-window-control
      aria-label={label}
      title={label}
      className={WINDOW_BUTTON_CLASS}
      onClick={() => void desktopWindowToggleMaximize()}
    >
      {maximized ? (
        <Copy className="size-3" strokeWidth={1.5} />
      ) : (
        <Square className="size-3" strokeWidth={1.5} />
      )}
    </button>
  );
}

/** «Приложение»: монохромный знак Nodus; точка — готовое обновление оболочки. */
function AppMenuButton({ onOpen }: { onOpen: () => void }) {
  const updateReady = useDesktopApp().updateState.status === 'available';
  return (
    <PanelIconButton title={ui.desktop.panelAppMenu} onClick={onOpen}>
      <LogoIcon className="size-3.5" />
      {updateReady && (
        <span className="absolute top-0.5 right-0.5 size-2 rounded-full bg-success" />
      )}
    </PanelIconButton>
  );
}
