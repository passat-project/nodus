import { useEffect, useRef, useState } from 'react';
import { Loader2, Moon, Sun } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { shellApi, type UpdateOutcome } from '../shell/shell-ipc.js';

const t = ui.desktop;

const PRIMARY_BTN =
  'bg-primary text-primary-foreground h-9 rounded-[10px] px-4 text-sm font-medium disabled:opacity-60';
const SECONDARY_BTN =
  'border-input bg-background hover:bg-accent h-9 rounded-[10px] border px-4 text-sm font-medium disabled:opacity-60';

/** Ключ локального хранения темы мини-UI экрана подключения. */
const SHELL_THEME_KEY = 'nodus-shell-theme-v1';

/** Карточка «Обновите приложение Nodus» (версия оболочки ниже minShellVersion). */
export function NeedsUpdateCard({
  busy,
  update,
  onUpdate,
  onChangeServer,
}: {
  busy: boolean;
  update: UpdateOutcome | null;
  onUpdate: () => void;
  onChangeServer: () => void;
}) {
  return (
    <section className="bg-card w-full max-w-md rounded-[14px] border p-6 shadow-sm">
      <h1 className="text-lg font-semibold">{t.updateRequiredTitle}</h1>
      <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{t.updateRequiredHint}</p>
      {update?.status === 'unavailable' ? (
        <p className="text-warning mt-3 text-sm">{t.updateUnavailable}</p>
      ) : update?.status === 'up-to-date' ? (
        <p className="text-muted-foreground mt-3 text-sm">{t.updateUpToDate}</p>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button type="button" onClick={onUpdate} disabled={busy} className={PRIMARY_BTN}>
          {busy ? t.connecting : t.updateNow}
        </button>
        <button type="button" onClick={onChangeServer} disabled={busy} className={SECONDARY_BTN}>
          {t.changeServer}
        </button>
      </div>
    </section>
  );
}

/**
 * Карточка «Нет связи с сервером» с ручным повтором, быстрой сменой сервера (#1503)
 * и спокойной индикацией фонового авто-повтора (#1505):
 * - фоновый пинг (`autoRetrying`) НЕ меняет подпись и состояние кнопок (никакого «мигания»);
 * - под адресом сервера закреплена строка фиксированной высоты (`min-h-5`, Δh = 0px)
 *   с тихим спиннером при проверке или спокойной подсказкой в паузе.
 */
export function OfflineCard({
  address,
  manualRetrying,
  autoRetrying,
  onRetry,
  onChangeServer,
}: {
  address: string;
  manualRetrying: boolean;
  autoRetrying: boolean;
  onRetry: () => void;
  onChangeServer: () => void;
}) {
  return (
    <section className="bg-card w-full max-w-md rounded-[14px] border p-6 shadow-sm">
      <h1 className="text-lg font-semibold">{t.offlineTitle}</h1>
      <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{t.offlineHint}</p>
      <p className="text-muted-foreground mt-1 truncate text-xs">{address}</p>
      <div className="text-muted-foreground mt-3 flex min-h-5 items-center gap-1.5 text-xs">
        {autoRetrying ? (
          <>
            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            <span>{t.offlineCheckingStatus}</span>
          </>
        ) : (
          <span>{t.offlineAutoRetryHint}</span>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" onClick={onRetry} disabled={manualRetrying} className={PRIMARY_BTN}>
          {manualRetrying ? t.connecting : t.retry}
        </button>
        <button
          type="button"
          onClick={onChangeServer}
          disabled={manualRetrying}
          className={SECONDARY_BTN}
        >
          {t.changeServer}
        </button>
      </div>
    </section>
  );
}

/**
 * Переключатель светлой и тёмной темы экрана подключения (#1505):
 * - фирменные иконки `Moon` / `Sun` из `lucide-react` 1-в-1 с `GlobalUtilities` портала;
 * - синхронизирует выбранную тему с Rust (`set_ui_theme`), чтобы при переходе на
 *   экран входа портал мгновенно подхватил тот же режим (и наоборот при возврате сюда).
 */
export function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  /** Невозвратный latch-флаг: если пользователь кликнул до резолва `getUiTheme()`,
   *  опоздавший ответ Rust не перезапишет его выбор (#1505). */
  const userChangedRef = useRef(false);

  // При монтировании читаем персистентную тему оболочки из Rust: после
  // «Сменить сервер» (в т.ч. через app.restart()) экран подключения откроется
  // в той же теме, что была на портале (#1505).
  useEffect(() => {
    let alive = true;
    void shellApi
      .getUiTheme()
      .then((shellTheme) => {
        if (!alive || userChangedRef.current) return;
        if (shellTheme === 'dark' || shellTheme === 'light') {
          setDark(shellTheme === 'dark');
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const theme = dark ? 'dark' : 'light';
    if (dark) {
      document.documentElement.dataset.theme = 'dark';
    } else {
      delete document.documentElement.dataset.theme;
    }
    try {
      localStorage.setItem(SHELL_THEME_KEY, theme);
    } catch {
      /* приватный режим — просто без персиста */
    }
  }, [dark]);

  const label = dark ? ui.topbar.themeToLight : ui.topbar.themeToDark;

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        userChangedRef.current = true;
        const nextDark = !dark;
        setDark(nextDark);
        // Явный выбор пользователя на экране подключения сохраняется в Rust
        // (и на диск `ui-theme.txt`), чтобы портал открылся в этой же теме (#1505).
        void shellApi.setUiTheme(nextDark ? 'dark' : 'light').catch(() => undefined);
      }}
      className="text-muted-foreground hover:bg-accent hover:text-foreground absolute top-[56px] right-4 flex size-9 items-center justify-center rounded-md transition-colors"
    >
      <span
        key={dark ? 'dark' : 'light'}
        className="flex animate-in duration-300 fade-in zoom-in-95"
      >
        {dark ? <Moon className="size-4" /> : <Sun className="size-4" />}
      </span>
    </button>
  );
}
