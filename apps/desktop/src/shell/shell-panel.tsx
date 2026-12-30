import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Copy, Link, Minus, RefreshCw, Square, X } from 'lucide-react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { SHELL_PANEL_HEIGHT, ui } from '@nodus/contracts';

import { LogoIcon } from './logo-icon.js';
import { shellApi } from './shell-ipc.js';
import { AppMenuDialog } from './app-menu-dialog.js';

const t = ui.desktop;

/** DOM-id кнопки максимизации — по нему snap-плагин оболочки навешивает
 *  нативный HTMAXBUTTON-оверлей (Win11 Snap Layouts, ADR-0055). Тот же id
 *  у кнопки панели портала — контракт имени один на обе страницы. */
const MAXIMIZE_BUTTON_ID = 'portal-window-maximize';

/** База иконок-заглушек панели 1-в-1 с эталоном `apps/web/src/app/shell/shell-panel.tsx`. */
const PANEL_BUTTON =
  'relative flex size-[1.8rem] items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35';

/** База кнопок окна мини-UI = веб-панель портала (#1038, #1505): широкая зона 46px,
 *  мягкие углы, тихий hover; закрытие — системный красный Win11 (#C42B1C) с белым глифом. */
const WIN_BTN =
  'text-muted-foreground flex h-7 w-[46px] items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground';
const WIN_BTN_CLOSE =
  'text-muted-foreground flex h-7 w-[46px] items-center justify-center rounded-md transition-colors hover:bg-[#C42B1C] hover:text-white active:bg-[#B22B26]';

/**
 * Панель безрамочного окна экрана подключения (ADR-0055, #1038, #1505):
 * визуально идентична основной панели портала (`apps/web/src/app/shell/shell-panel.tsx`) —
 * векторные SVG-иконки `lucide-react` и фирменный `LogoIcon` вместо текстовых эмодзи-заглушек.
 */
export function ShellPanel() {
  const [maximized, setMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Оверлей перехватывает pointer-события над кнопкой максимизации —
  // :hover страницы не срабатывает; плагин прокидывает вход/выход курсора событиями.
  const [snapHover, setSnapHover] = useState(false);

  useEffect(() => {
    let alive = true;
    const query = () =>
      void shellApi
        .windowIsMaximized()
        .then((m) => {
          if (alive) setMaximized(m);
        })
        .catch(() => undefined);
    query();
    window.addEventListener('resize', query);
    return () => {
      alive = false;
      window.removeEventListener('resize', query);
    };
  }, []);

  useEffect(() => {
    const win = getCurrentWebviewWindow();
    const unsubs: Array<Promise<() => void>> = [
      win.listen('tauri-snap://snap/mouseenter', () => setSnapHover(true)),
      win.listen('tauri-snap://snap/mouseleave', () => setSnapHover(false)),
    ];
    return () => {
      void Promise.all(unsubs).then((fns) => fns.forEach((fn) => fn()));
    };
  }, []);

  return (
    <>
      <header
        className="bg-card border-border fixed inset-x-0 top-0 z-40 flex items-center justify-between border-b"
        style={{ height: SHELL_PANEL_HEIGHT }}
      >
        <div className="flex items-center pl-1" aria-hidden="true">
          {/* Неактивные SVG-иконки навигации 1-в-1 с основной шапкой портала (#1505). */}
          <NavStub label={t.panelBack}>
            <ArrowLeft className="size-3.5" strokeWidth={1.75} />
          </NavStub>
          <NavStub label={t.panelForward}>
            <ArrowRight className="size-3.5" strokeWidth={1.75} />
          </NavStub>
          <NavStub label={t.panelReload}>
            <RefreshCw className="size-3.5" strokeWidth={1.75} />
          </NavStub>
          <NavStub label={t.panelCopyAddress}>
            <Link className="size-3.5" strokeWidth={1.75} />
          </NavStub>
        </div>
        {/* Пустое место строки: перетаскивание окна и разворот двойным кликом
            (счётчик кликов `detail` как в штатной drag-зоне Tauri, #2033). */}
        <div
          className="h-full flex-1"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            if (e.detail === 2) {
              e.preventDefault();
              void shellApi.windowToggleMaximize();
              return;
            }
            if (e.detail === 1) void shellApi.windowStartDragging();
          }}
        />
        <div className="flex items-center pr-1">
          <button
            type="button"
            title={t.panelAppMenu}
            aria-label={t.panelAppMenu}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
            className={PANEL_BUTTON}
          >
            <LogoIcon className="size-3.5" />
          </button>
          <button
            type="button"
            title={t.panelWindowMinimize}
            aria-label={t.panelWindowMinimize}
            onClick={() => void shellApi.windowMinimize()}
            className={WIN_BTN}
          >
            <Minus className="size-3" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            id={MAXIMIZE_BUTTON_ID}
            title={maximized ? t.panelWindowRestore : t.panelWindowMaximize}
            aria-label={maximized ? t.panelWindowRestore : t.panelWindowMaximize}
            onClick={() => void shellApi.windowToggleMaximize()}
            className={`${WIN_BTN}${snapHover ? ' bg-accent text-foreground' : ''}`}
          >
            {maximized ? (
              <Copy className="size-3" strokeWidth={1.5} />
            ) : (
              <Square className="size-3" strokeWidth={1.5} />
            )}
          </button>
          <button
            type="button"
            title={t.panelWindowClose}
            aria-label={t.panelWindowClose}
            onClick={() => void shellApi.windowClose()}
            className={WIN_BTN_CLOSE}
          >
            <X className="size-3" strokeWidth={1.5} />
          </button>
        </div>
      </header>
      {menuOpen ? <AppMenuDialog onClose={() => setMenuOpen(false)} /> : null}
    </>
  );
}

/** Неактивная SVG-кнопка навигации на экране подключения (1-в-1 с шапкой портала). */
function NavStub({ label, children }: { label: string; children: ReactNode }) {
  return (
    <button type="button" disabled title={label} aria-label={label} className={PANEL_BUTTON}>
      {children}
    </button>
  );
}
