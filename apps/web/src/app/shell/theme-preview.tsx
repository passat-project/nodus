import { Moon, Sun } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useShellStore } from './shell-store.js';

/** Мини-схема парящего островка Nodus поверх фона (в светлой или тёмной палитре). */
export function ThemeMiniPreview({
  background,
  thumbUrl,
  isDark,
  compact = false,
}: {
  background?: string;
  thumbUrl?: string;
  isDark: boolean;
  compact?: boolean;
}) {
  const islandStyle = isDark
    ? { backgroundColor: '#121214', borderColor: 'rgb(255 255 255 / 0.12)' }
    : { backgroundColor: '#fbfaf9', borderColor: 'rgb(22 35 58 / 0.10)' };
  const railBarStyle = {
    backgroundColor: isDark ? 'rgb(255 255 255 / 0.34)' : 'rgb(22 35 58 / 0.32)',
  };
  const headerBarStyle = {
    backgroundColor: isDark ? 'rgb(255 255 255 / 0.20)' : 'rgb(22 35 58 / 0.16)',
  };
  const wellColors = isDark ? ['#0d0d0f', '#131a26', '#13221c'] : ['#ece9e5', '#e3eaf4', '#e2efe8'];

  return (
    <span
      aria-hidden
      className={cn(
        'relative block w-full overflow-hidden rounded-lg',
        compact ? 'h-[48px]' : 'h-[82px]',
      )}
      style={background ? { background } : undefined}
    >
      {thumbUrl ? (
        <>
          <img
            src={thumbUrl}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 h-full w-full scale-105 object-cover blur-[1.5px]"
          />
          <span
            className="absolute inset-0"
            style={{
              background: isDark ? 'rgb(10 12 18 / 0.36)' : 'rgb(248 247 245 / 0.32)',
            }}
          />
        </>
      ) : null}

      <span className="relative z-10 flex h-full w-full items-stretch gap-1 p-1.5">
        <span className="flex w-[22%] flex-col gap-1 pt-1 pl-0.5">
          <span className="h-1 w-3/4 rounded-full" style={railBarStyle} />
          <span className="h-1 w-full rounded-full opacity-70" style={railBarStyle} />
          <span className="h-1 w-2/3 rounded-full opacity-70" style={railBarStyle} />
        </span>
        <span
          className="flex flex-1 flex-col gap-1 rounded-[5px] border p-1.5 shadow-xs"
          style={islandStyle}
        >
          <span className="h-1 w-2/5 rounded-full" style={headerBarStyle} />
          {!compact ? (
            <span className="mt-0.5 grid flex-1 grid-cols-3 gap-1">
              {wellColors.map((color) => (
                <span key={color} className="rounded-[3px]" style={{ backgroundColor: color }} />
              ))}
            </span>
          ) : null}
        </span>
      </span>
    </span>
  );
}

/** Сегментный переключатель «Светлая / Тёмная» для поповера и окна «Оформление». */
export function ThemeModeSegment({ compact = false }: { compact?: boolean }) {
  const theme = useShellStore((s) => s.theme);
  const setTheme = useShellStore((s) => s.setTheme);

  return (
    <div
      role="radiogroup"
      aria-label={ui.appearance.modeLabel}
      className={cn(
        'grid grid-cols-2 gap-1 rounded-lg bg-muted/70 p-0.5',
        compact ? 'w-full' : 'w-[220px]',
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={theme === 'light'}
        onClick={() => setTheme('light')}
        className={cn(
          'flex h-[28px] items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors',
          theme === 'light'
            ? 'bg-card text-foreground shadow-xs'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <Sun className="size-[14px] shrink-0" strokeWidth={1.75} />
        <span className="optical-center">{ui.appearance.light}</span>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={theme === 'dark'}
        onClick={() => setTheme('dark')}
        className={cn(
          'flex h-[28px] items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors',
          theme === 'dark'
            ? 'bg-primary text-primary-foreground shadow-xs'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <Moon className="size-[14px] shrink-0" strokeWidth={1.75} />
        <span className="optical-center">{ui.appearance.dark}</span>
      </button>
    </div>
  );
}
