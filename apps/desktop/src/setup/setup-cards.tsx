import { useEffect, useState } from 'react';
import { ui } from '@nodus/contracts';

import type { UpdateOutcome } from '../shell/shell-ipc.js';

const t = ui.desktop;

const PRIMARY_BTN =
  'bg-primary text-primary-foreground h-9 rounded-[10px] px-4 text-sm font-medium disabled:opacity-60';
const SECONDARY_BTN =
  'border-input bg-background hover:bg-accent h-9 rounded-[10px] border px-4 text-sm font-medium disabled:opacity-60';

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

/** Карточка «Нет связи с сервером» с ручным повтором и быстрой сменой сервера (#1503). */
export function OfflineCard({
  address,
  busy,
  retrying,
  onRetry,
  onChangeServer,
}: {
  address: string;
  busy: boolean;
  retrying: boolean;
  onRetry: () => void;
  onChangeServer: () => void;
}) {
  return (
    <section className="bg-card w-full max-w-md rounded-[14px] border p-6 shadow-sm">
      <h1 className="text-lg font-semibold">{t.offlineTitle}</h1>
      <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{t.offlineHint}</p>
      <p className="text-muted-foreground mt-1 truncate text-xs">{address}</p>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button type="button" onClick={onRetry} disabled={busy} className={PRIMARY_BTN}>
          {retrying ? t.connecting : t.retry}
        </button>
        <button type="button" onClick={onChangeServer} disabled={busy} className={SECONDARY_BTN}>
          {t.changeServer}
        </button>
      </div>
    </section>
  );
}

/** Переключатель тёмной темы экрана подключения (persist до первой отрисовки).
 *  Под панелью окна (ADR-0055): верхнюю полосу строки занимает панель. */
export function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try {
      localStorage.setItem('nodus-shell-theme-v1', dark ? 'dark' : 'light');
    } catch {
      /* приватный режим — просто без персиста */
    }
  }, [dark]);
  return (
    <button
      type="button"
      aria-label={t.themeToggle}
      onClick={() => setDark((v) => !v)}
      className="text-muted-foreground hover:text-foreground absolute right-4 top-[56px] h-9 w-9 rounded-[10px] text-sm"
    >
      {dark ? '☀' : '☾'}
    </button>
  );
}
