import type { ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import { LogoIcon } from './logo-icon.js';
import { ShellPanel } from './shell-panel.js';
import { useShellStore } from './shell-store.js';

/**
 * Общий публичный каркас страниц аутентификации и одноразовых ссылок (#101, #1486):
 * плоский фон, `ShellPanel` в десктоп-оболочке (#1038), переключатель темы в
 * правом верхнем углу 1-в-1 с `LoginPage` (#1505) и центрированная карточка `node-panel`.
 */
export function PublicAuthShell({
  children,
  showBrandHeader = true,
}: {
  children: ReactNode;
  /** Показывать компактную шапку с логотипом Nodus внутри карточки (дефолт — да). */
  showBrandHeader?: boolean;
}) {
  const theme = useShellStore((s) => s.theme);
  const toggleTheme = useShellStore((s) => s.toggleTheme);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {isDesktopShell() ? <ShellPanel /> : null}
      <main className="relative flex flex-1 items-center justify-center p-4">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? ui.topbar.themeToLight : ui.topbar.themeToDark}
          title={theme === 'dark' ? ui.topbar.themeToLight : ui.topbar.themeToDark}
          className="absolute top-4 right-4 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <span key={theme} className="flex animate-in duration-300 fade-in zoom-in-95">
            {theme === 'dark' ? <Moon /> : <Sun />}
          </span>
        </Button>
        <div className="node-panel w-full max-w-sm p-8">
          {showBrandHeader ? (
            <div className="mb-6 flex flex-col items-center gap-2">
              <LogoIcon className="size-10 text-foreground" />
              <span className="font-mono text-label-sm tracking-[0.16em] text-muted-foreground uppercase">
                {ui.auth.title}
              </span>
            </div>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
