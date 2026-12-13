import { useCallback, useEffect, useRef, useState } from 'react';
import { SHELL_PANEL_HEIGHT, ui } from '@nodus/contracts';

import { ShellPanel } from '../shell/shell-panel.js';
import { shellApi, type ConnectionState, type UpdateOutcome } from '../shell/shell-ipc.js';

const t = ui.desktop;

/**
 * Расписание автоповторов подключения на экране офлайна (#1493):
 * быстрые первые 4 попытки после загрузки ОС (Wi-Fi/VPN), затем плавный рост
 * до 60 с, чтобы не шуметь в логе и не создавать шторм при длительном офлайне.
 */
const OFFLINE_RETRY_MAX_MS = 60_000;
const OFFLINE_RETRY_DELAYS_MS = [
  3_000,
  5_000,
  10_000,
  15_000,
  30_000,
  OFFLINE_RETRY_MAX_MS,
] as const;

/** Минимальный и максимальный джиттер при событии `online` (защита от залпа клиентов). */
const ONLINE_JITTER_MIN_MS = 300;
const ONLINE_JITTER_SPAN_MS = 1_200;

/** Добавляет 0..25% случайного джиттера к базовой паузе backoff. */
function withBackoffJitter(baseMs: number): number {
  return baseMs + Math.floor(Math.random() * Math.floor(baseMs * 0.25));
}

/**
 * Экран «Адрес портала» (модель Битрикса) + производные состояния подключения:
 * офлайн-заглушка с автоповтором и ручным повтором и экран «обновите приложение»
 * (minShellVersion). Живёт в главном окне до навигации на портал; после
 * «Сменить сервер» из трея оболочка возвращается сюда же. Сверху — панель
 * безрамочного окна (ADR-0055): кнопки окна и «Приложение» до подключения к порталу.
 */
export function SetupScreen() {
  const [state, setState] = useState<ConnectionState>({ status: 'idle' });
  const [retrying, setRetrying] = useState(false);
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateOutcome | null>(null);
  /** Защита от параллельных запросов `retry` (таймер, событие `online`, ручной клик). */
  const retryInFlightRef = useRef(false);
  /** Индекс текущей паузы backoff для автоповтора офлайна. */
  const retryAttemptRef = useRef(0);
  /** Событие `online` пришло, пока текущий запрос ещё висел в таймауте: повторить сразу после завершения. */
  const retryOnFinishRef = useRef(false);
  /** Таймер джиттера для события `online` (очищается при анмаунте и ручном клике). */
  const onlineTimerRef = useRef<number | null>(null);
  /** Признак живого компонента: исключает `setState` после размонтирования. */
  const mountedRef = useRef(true);

  const clearOnlineTimer = useCallback(() => {
    if (onlineTimerRef.current !== null) {
      window.clearTimeout(onlineTimerRef.current);
      onlineTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearOnlineTimer();
    };
  }, [clearOnlineTimer]);

  /**
   * Повторная попытка подключения к сохранённому/зашитому адресу портала.
   * Не затирает экран `offline` переходом в `connecting`, чтобы карточка
   * «Нет связи с сервером» не мигала пустой формой ввода адреса.
   */
  const retry = useCallback(async () => {
    if (retryInFlightRef.current) return;
    clearOnlineTimer();
    retryInFlightRef.current = true;
    retryOnFinishRef.current = false;
    if (mountedRef.current) {
      setRetrying(true);
      setState((prev) => (prev.status === 'offline' ? prev : { status: 'connecting' }));
    }
    let next: ConnectionState;
    try {
      next = await shellApi.retry().catch(() => ({ status: 'idle' as const }));
      if (mountedRef.current) {
        setState(next);
      }
    } finally {
      retryInFlightRef.current = false;
      if (mountedRef.current) {
        setRetrying(false);
      }
    }
    // Если сеть поднялась (`online`) во время таймаута старого запроса —
    // не ждём длинный backoff, планируем быстрый повтор с коротким джиттером.
    if (mountedRef.current && next.status === 'offline' && retryOnFinishRef.current) {
      retryOnFinishRef.current = false;
      retryAttemptRef.current = 0;
      const jitterMs = ONLINE_JITTER_MIN_MS + Math.floor(Math.random() * ONLINE_JITTER_SPAN_MS);
      onlineTimerRef.current = window.setTimeout(() => {
        onlineTimerRef.current = null;
        void retry();
      }, jitterMs);
    }
  }, [clearOnlineTimer]);

  useEffect(() => {
    let active = true;
    void shellApi.getState().then((initial) => {
      if (!active || !mountedRef.current) return;
      setState(initial);
      // Автоподключение по сохранённому/зашитому адресу: старт Windows,
      // перезапуск после обновления — сотрудник ничего не вводит (ADR-0019).
      if (initial.status === 'idle' && initial.savedAddress) {
        void retry();
      }
    });
    return () => {
      active = false;
    };
  }, [retry]);

  // Слушатель появления сети `online`: активен, пока экран на офлайн-заглушке
  // или выполняет стартовое подключение, и не сбрасывается во время `retrying`.
  useEffect(() => {
    const watchOnline = state.status === 'offline' || state.status === 'connecting' || retrying;
    if (!watchOnline) {
      if (state.status === 'ready' || state.status === 'idle') {
        retryAttemptRef.current = 0;
        retryOnFinishRef.current = false;
      }
      return;
    }
    const handleOnline = () => {
      retryAttemptRef.current = 0;
      if (retryInFlightRef.current) {
        retryOnFinishRef.current = true;
        return;
      }
      clearOnlineTimer();
      const jitterMs = ONLINE_JITTER_MIN_MS + Math.floor(Math.random() * ONLINE_JITTER_SPAN_MS);
      onlineTimerRef.current = window.setTimeout(() => {
        onlineTimerRef.current = null;
        void retry();
      }, jitterMs);
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [state.status, retrying, retry, clearOnlineTimer]);

  // Таймер backoff: тикает только когда экран в покое на офлайн-заглушке.
  useEffect(() => {
    if (state.status !== 'offline' || retrying) {
      return;
    }
    const idx = Math.min(retryAttemptRef.current, OFFLINE_RETRY_DELAYS_MS.length - 1);
    const baseDelayMs = OFFLINE_RETRY_DELAYS_MS[idx] ?? OFFLINE_RETRY_MAX_MS;
    const delayMs = withBackoffJitter(baseDelayMs);
    const timer = window.setTimeout(() => {
      retryAttemptRef.current += 1;
      void retry();
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [state.status, retrying, retry]);

  const busy = state.status === 'connecting' || retrying || update?.status === 'installing';

  async function connect() {
    setError(null);
    clearOnlineTimer();
    retryAttemptRef.current = 0;
    retryOnFinishRef.current = false;
    setState({ status: 'connecting' });
    try {
      setState(await shellApi.connect(address));
    } catch (e) {
      // Rust возвращает коды ('invalid_address') — строку показывает UI (I15).
      setError(e === 'invalid_address' ? t.invalidAddress : String(e));
      setState({ status: 'idle' });
    }
  }

  /** Ручной повтор подключения с обнулением backoff и немедленным запуском. */
  function handleManualRetry() {
    clearOnlineTimer();
    retryAttemptRef.current = 0;
    retryOnFinishRef.current = false;
    void retry();
  }

  async function runUpdater() {
    setUpdate({ status: 'installing' });
    setUpdate(await shellApi.runUpdater().catch(() => ({ status: 'unavailable' as const })));
  }

  return (
    <div
      className="bg-background text-foreground flex min-h-screen flex-col items-center justify-center gap-6 font-sans"
      style={{ paddingTop: SHELL_PANEL_HEIGHT }}
    >
      <ShellPanel />
      <ThemeToggle />
      {state.status === 'needs-update' ? (
        <section className="bg-card w-full max-w-md rounded-[14px] border p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{t.updateRequiredTitle}</h1>
          <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
            {t.updateRequiredHint}
          </p>
          {update?.status === 'unavailable' ? (
            <p className="text-warning mt-3 text-sm">{t.updateUnavailable}</p>
          ) : null}
          <button
            type="button"
            onClick={() => void runUpdater()}
            disabled={busy}
            className="bg-primary text-primary-foreground mt-5 h-9 rounded-[10px] px-4 text-sm font-medium disabled:opacity-60"
          >
            {busy ? t.connecting : t.updateNow}
          </button>
        </section>
      ) : state.status === 'offline' ? (
        <section className="bg-card w-full max-w-md rounded-[14px] border p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{t.offlineTitle}</h1>
          <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{t.offlineHint}</p>
          <p className="text-muted-foreground mt-1 truncate text-xs">{state.address}</p>
          <button
            type="button"
            onClick={handleManualRetry}
            disabled={busy}
            className="bg-primary text-primary-foreground mt-5 h-9 rounded-[10px] px-4 text-sm font-medium disabled:opacity-60"
          >
            {retrying ? t.connecting : t.retry}
          </button>
        </section>
      ) : (
        <section className="bg-card w-full max-w-md rounded-[14px] border p-6 shadow-sm">
          <h1 className="text-lg font-semibold">{t.connectTitle}</h1>
          <p className="text-muted-foreground mt-2 text-sm leading-relaxed">{t.connectHint}</p>
          <label className="mt-5 block text-sm font-medium" htmlFor="portal-address">
            {t.addressLabel}
          </label>
          <input
            id="portal-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busy) void connect();
            }}
            placeholder={t.addressPlaceholder}
            autoFocus
            spellCheck={false}
            className="border-input bg-background focus:ring-ring mt-1.5 h-10 w-full rounded-[10px] border px-3 text-sm outline-none focus:ring-2"
          />
          {error ? <p className="text-destructive mt-2 text-sm">{error}</p> : null}
          {address.trim().toLowerCase().startsWith('http://') ? (
            <p className="text-warning mt-2 text-sm leading-snug">{t.insecureWarning}</p>
          ) : null}
          <button
            type="button"
            onClick={() => void connect()}
            disabled={busy || address.trim().length === 0}
            className="bg-primary text-primary-foreground mt-5 h-9 rounded-[10px] px-4 text-sm font-medium disabled:opacity-60"
          >
            {busy ? t.connecting : t.connect}
          </button>
        </section>
      )}
    </div>
  );
}

/** Переключатель тёмной темы экрана подключения (persist до первой отрисовки).
 *  Под панелью окна (ADR-0055): верхнюю полосу строки занимает панель. */
function ThemeToggle() {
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
