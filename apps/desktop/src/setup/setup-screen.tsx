import { useCallback, useEffect, useRef, useState } from 'react';
import { SHELL_PANEL_HEIGHT, ui } from '@nodus/contracts';

import { ShellPanel } from '../shell/shell-panel.js';
import { shellApi, type ConnectionState, type UpdateOutcome } from '../shell/shell-ipc.js';
import { NeedsUpdateCard, OfflineCard, ThemeToggle } from './setup-cards.js';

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
  const [retryingMode, setRetryingMode] = useState<'none' | 'manual' | 'auto'>('none');
  const [address, setAddress] = useState('');
  const [defaultAddress, setDefaultAddress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateOutcome | null>(null);
  /** Защита от параллельных фоновых `retry` (таймер, событие `online`). */
  const retryInFlightRef = useRef(false);
  /** Монотонный номер попытки retry (зеркало `connect_epoch` в Rust):
   *  устаревший ответ после ручного клика, `connect()` или `changeServer()` игнорируется (#1505). */
  const retrySeqRef = useRef(0);
  /** Защита от двойного клика по «Сменить сервер» во время `await`. */
  const changingServerRef = useRef(false);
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
   * `manual = true` — явный клик пользователя по «Повторить» (вытесняет фоновый пинг
   * через `retrySeqRef` и показывает «Подключаемся…»);
   * `manual = false` — фоновый авто-повтор (кнопки остаются статичными, #1505).
   */
  const retry = useCallback(
    async (manual = false) => {
      if (!manual && retryInFlightRef.current) return;
      clearOnlineTimer();
      const seq = ++retrySeqRef.current;
      retryInFlightRef.current = true;
      retryOnFinishRef.current = false;
      if (mountedRef.current) {
        setRetryingMode(manual ? 'manual' : 'auto');
        setState((prev) => (prev.status === 'offline' ? prev : { status: 'connecting' }));
      }
      let next: ConnectionState;
      try {
        next = await shellApi.retry().catch(() => ({ status: 'idle' as const }));
        if (!mountedRef.current || retrySeqRef.current !== seq) return;
        setState(next);
      } finally {
        if (retrySeqRef.current === seq) {
          retryInFlightRef.current = false;
          if (mountedRef.current) {
            setRetryingMode('none');
          }
        }
      }
      // Если сеть поднялась (`online`) во время таймаута старого запроса —
      // не ждём длинный backoff, планируем быстрый повтор с коротким джиттером.
      if (
        mountedRef.current &&
        retrySeqRef.current === seq &&
        next.status === 'offline' &&
        retryOnFinishRef.current
      ) {
        retryOnFinishRef.current = false;
        retryAttemptRef.current = 0;
        const jitterMs = ONLINE_JITTER_MIN_MS + Math.floor(Math.random() * ONLINE_JITTER_SPAN_MS);
        onlineTimerRef.current = window.setTimeout(() => {
          onlineTimerRef.current = null;
          void retry(false);
        }, jitterMs);
      }
    },
    [clearOnlineTimer],
  );

  useEffect(() => {
    let active = true;
    void shellApi.getState().then((initial) => {
      if (!active || !mountedRef.current) return;
      setState(initial);
      if (initial.status === 'idle') {
        setDefaultAddress(initial.defaultAddress ?? null);
        // Автоподключение по сохранённому/зашитому адресу: старт Windows,
        // перезапуск после обновления — сотрудник ничего не вводит (ADR-0019).
        if (initial.savedAddress) {
          void retry();
        } else {
          const suggested = initial.defaultAddress ?? initial.lastAddress ?? '';
          if (suggested) setAddress((prev) => (prev ? prev : suggested));
        }
      }
    });
    return () => {
      active = false;
    };
  }, [retry]);

  const retrying = retryingMode !== 'none';

  // Слушатель появления сети `online`: активен только на офлайн-заглушке и во
  // время автоповтора `retry()` (но не во время ручного `connect()` формы ввода).
  useEffect(() => {
    const watchOnline = state.status === 'offline' || retrying;
    if (!watchOnline) {
      clearOnlineTimer();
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
        void retry(false);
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
      void retry(false);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [state.status, retrying, retry]);

  const busy =
    state.status === 'connecting' || retryingMode === 'manual' || update?.status === 'installing';

  async function connect() {
    setError(null);
    setUpdate(null);
    clearOnlineTimer();
    // Инвалидируем возможный фоновый retry, чтобы его ответ не затёр новое подключение.
    retrySeqRef.current += 1;
    retryInFlightRef.current = false;
    setRetryingMode('none');
    retryAttemptRef.current = 0;
    retryOnFinishRef.current = false;
    setState({ status: 'connecting' });
    try {
      setState(await shellApi.connect(address));
    } catch (e) {
      // Rust возвращает стабильные коды ('invalid_address', 'insecure_http') — строку показывает UI (I15).
      setError(
        e === 'invalid_address'
          ? t.invalidAddress
          : e === 'insecure_http'
            ? t.insecureBlocked
            : t.connectFailed,
      );
      setState({ status: 'idle' });
    }
  }

  /** Ручной повтор подключения с обнулением backoff и немедленным запуском. */
  function handleManualRetry() {
    clearOnlineTimer();
    retryAttemptRef.current = 0;
    retryOnFinishRef.current = false;
    void retry(true);
  }

  /** Переход к выбору другого сервера с экрана офлайна или обновления (#1503, #1505). */
  async function handleChangeServer() {
    if (changingServerRef.current) return;
    changingServerRef.current = true;
    clearOnlineTimer();
    // Инвалидируем летящий фоновый retry, чтобы его завершение не сбросило форму ввода.
    retrySeqRef.current += 1;
    retryInFlightRef.current = false;
    setRetryingMode('none');
    retryAttemptRef.current = 0;
    retryOnFinishRef.current = false;
    setError(null);
    setUpdate(null);
    try {
      const next: ConnectionState = await shellApi
        .changeServer()
        .catch((): ConnectionState => ({ status: 'idle' }));
      if (!mountedRef.current) return;
      setState(next);
      if (next.status === 'idle') {
        setDefaultAddress(next.defaultAddress ?? null);
        setAddress(next.defaultAddress ?? next.lastAddress ?? '');
      }
    } finally {
      changingServerRef.current = false;
    }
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
        <NeedsUpdateCard
          busy={busy}
          update={update}
          onUpdate={() => void runUpdater()}
          onChangeServer={() => void handleChangeServer()}
        />
      ) : state.status === 'offline' ? (
        <OfflineCard
          address={state.address}
          manualRetrying={retryingMode === 'manual'}
          autoRetrying={retryingMode === 'auto'}
          onRetry={handleManualRetry}
          onChangeServer={() => void handleChangeServer()}
        />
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
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void connect()}
              disabled={busy || address.trim().length === 0}
              className="bg-primary text-primary-foreground h-9 rounded-[10px] px-4 text-sm font-medium disabled:opacity-60"
            >
              {busy ? t.connecting : t.connect}
            </button>
            {defaultAddress && address.trim() !== defaultAddress ? (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setAddress(defaultAddress);
                }}
                disabled={busy}
                className="border-input bg-background hover:bg-accent h-9 rounded-[10px] border px-4 text-sm font-medium disabled:opacity-60"
              >
                {t.defaultServer}
              </button>
            ) : null}
          </div>
        </section>
      )}
    </div>
  );
}
