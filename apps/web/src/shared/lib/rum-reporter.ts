import type { RumMetric, RumRating } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { registerSessionReset } from '../session-reset.js';

/** Порог фиксации медленного взаимодействия (INP, мс). */
const INP_THRESHOLD_MS = 200;
/** Порог фиксации медленного LCP (мс). */
const LCP_THRESHOLD_MS = 2_500;
/** Порог фиксации длинного кадра анимации (LoAF, мс). */
const LOAF_THRESHOLD_MS = 150;
/** Верхний предел валидного значения метрики (соответствует rumMetricSchema ≤ 60 000 мс). */
const MAX_METRIC_VALUE_MS = 60_000;
/** Максимальный размер буфера до принудительной отправки. */
const MAX_BUFFER_SIZE = 10;
/** Период фоновой отправки накопленного буфера (мс). */
const FLUSH_INTERVAL_MS = 15_000;

const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT_RE = /^\d{4,}$/;
const SAFE_TARGET_TOKEN_RE = /^[a-zA-Z0-9_-]{1,40}$/;
/** Маршруты с одноразовыми секретными токенами (#101, ADR-0054 §8). */
const TOKEN_SEGMENT_PARENTS = new Set(['invite', 'reset', 'invitations', 'password-resets']);
/** Минимальная длина непрозрачного сегмента (токена/хэша), подлежащего маскированию. */
const OPAQUE_SEGMENT_MIN_LEN = 24;

/** Проверяет, относится ли путь к одноразовым ссылкам приглашения/сброса пароля. */
export function isSensitiveTokenRoute(rawPath: string): boolean {
  const path = (rawPath.split('#')[0] ?? '/').split('?')[0] ?? '/';
  const first = path.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
  return TOKEN_SEGMENT_PARENTS.has(first);
}

/**
 * Нормализует путь URL для RUM: убирает query/hash, заменяет одноразовые токены
 * (`/invite/*`, `/reset/*`), длинные высокоэнтропийные сегменты (≥ 24 символов),
 * UUID и длинные числовые ID, ограничивает длину 120 символами.
 */
export function normalizeRumRoute(rawPath: string): string {
  const withoutHash = rawPath.split('#')[0] ?? '/';
  const withoutQuery = withoutHash.split('?')[0] ?? '/';
  const segments = withoutQuery.split('/').filter(Boolean);
  const cleaned: string[] = [];

  for (const segment of segments) {
    const prev = cleaned.at(-1)?.toLowerCase() ?? '';
    if (TOKEN_SEGMENT_PARENTS.has(prev)) {
      cleaned.push(':token');
      continue;
    }
    if (UUID_SEGMENT_RE.test(segment) || NUMERIC_SEGMENT_RE.test(segment)) {
      cleaned.push(':id');
      continue;
    }
    const safe = segment.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe) continue;
    cleaned.push(safe.length >= OPAQUE_SEGMENT_MIN_LEN ? ':token' : safe);
  }
  const route = `/${cleaned.join('/')}`;
  return route.slice(0, 120) || '/';
}

/** Проверяет, что значение метрики конечное и укладывается в контрактный диапазон 0..60 000. */
export function isValidRumValue(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= MAX_METRIC_VALUE_MS;
}

/** Оценивает рейтинг метрики по порогам Core Web Vitals. */
export function classifyRumRating(name: RumMetric['name'], value: number): RumRating {
  if (name === 'INP') return value > 500 ? 'poor' : value >= 200 ? 'needs-improvement' : 'good';
  if (name === 'LCP') return value > 4_000 ? 'poor' : value >= 2_500 ? 'needs-improvement' : 'good';
  if (name === 'LOAF') return value > 300 ? 'poor' : value >= 150 ? 'needs-improvement' : 'good';
  return value > 0.25 ? 'poor' : value >= 0.1 ? 'needs-improvement' : 'good';
}

/** Возвращает безопасный идентификатор целевого DOM-элемента без пользовательского текста. */
export function describeRumTarget(target: EventTarget | null | undefined): string | undefined {
  if (!target || typeof target !== 'object' || !('tagName' in target)) return undefined;
  const el = target as Element;
  const tag = String(el.tagName || '').toLowerCase();
  if (!SAFE_TARGET_TOKEN_RE.test(tag)) return undefined;

  const rumAttr = el.getAttribute?.('data-rum');
  if (rumAttr && SAFE_TARGET_TOKEN_RE.test(rumAttr)) {
    return `${tag}.${rumAttr}`.slice(0, 80);
  }
  const idAttr = el.id;
  if (idAttr && SAFE_TARGET_TOKEN_RE.test(idAttr)) {
    return `${tag}#${idAttr}`.slice(0, 80);
  }
  return tag;
}

/** Опции контроллера отправки RUM (удобно для тестирования и изоляции окружения). */
export interface RumReporterOptions {
  /** Возвращает текущий Bearer access-токен (при null метрики не копятся и не отправляются). */
  getAccessToken?: () => string | null;
  /** Возвращает текущий pathname браузера. */
  getPathname?: () => string;
  /** Транспорт отправки батча (по умолчанию `fetch` с `keepalive: true`). */
  send?: (metrics: RumMetric[], token: string) => void;
  /** Интервал автоотправки (мс). */
  flushIntervalMs?: number;
}

/**
 * Компактный буфер отправки клиентских метрик на `/api/v1/observability/rum`.
 * Не копит записи без активной сессии (исключает перенос маршрутов между анонимной
 * и залогиненной сессиями), не ретраит ошибки сети и не вмешивается в UX.
 */
export class RumMetricBuffer {
  private queue: RumMetric[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly getAccessToken: () => string | null;
  private readonly sendFn: (metrics: RumMetric[], token: string) => void;
  private readonly flushIntervalMs: number;

  constructor(options: RumReporterOptions = {}) {
    this.getAccessToken = options.getAccessToken ?? (() => useAuthStore.getState().accessToken);
    this.sendFn = options.send ?? defaultSendRum;
    this.flushIntervalMs = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
  }

  /** Добавляет валидную метрику в буфер только при активном токене; сбрасывает при лимите. */
  push(metric: RumMetric): void {
    if (!this.getAccessToken()) {
      this.queue = [];
      return;
    }
    if (!isValidRumValue(metric.value)) return;
    this.queue.push(metric);
    if (this.queue.length >= MAX_BUFFER_SIZE) {
      this.flush();
    }
  }

  /** Запускает периодическую отправку буфера. */
  startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.flush(), this.flushIntervalMs);
  }

  /** Останавливает таймер и сбрасывает остаток буфера. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.flush();
  }

  /** Очищает накопленные метрики без отправки (при смене/сбросе сессии, W16-23). */
  clear(): void {
    this.queue = [];
  }

  /** Отправляет накопленные метрики, если пользователь авторизован. */
  flush(): void {
    if (this.queue.length === 0) return;
    const token = this.getAccessToken();
    const batch = this.queue.splice(0, 20);
    if (!token) return;
    this.sendFn(batch, token);
  }
}

/** Fire-and-forget отправка RUM-батча на собственный API портала (zero cloud, I11). */
export function defaultSendRum(metrics: RumMetric[], token: string): void {
  try {
    void fetch('/api/v1/observability/rum', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ metrics }),
      credentials: 'same-origin',
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* игнорируем ошибки среды при закрытии вкладки */
  }
}

interface PerformanceEventEntryLike extends PerformanceEntry {
  interactionId?: number;
  target?: EventTarget | null;
}

let activeStop: (() => void) | null = null;

/**
 * Запускает лёгкий self-hosted сбор клиентских метрик производительности
 * (`INP > 200 мс`, `LCP > 2500 мс`, `LOAF > 150 мс`) через нативный `PerformanceObserver`.
 * Игнорирует маршруты с одноразовыми токенами (`/invite/*`, `/reset/*`) и фоновые вкладки LCP.
 * Возвращает функцию остановки (для тестов и HMR).
 */
export function startRumReporter(options: RumReporterOptions = {}): () => void {
  if (activeStop) return activeStop;
  if (typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
    return () => undefined;
  }

  const getPathname = options.getPathname ?? (() => window.location.pathname);
  const buffer = new RumMetricBuffer(options);
  buffer.startTimer();

  const observers: PerformanceObserver[] = [];
  const supported = PerformanceObserver.supportedEntryTypes ?? [];
  // Фоновая вкладка (Ctrl+Click) даёт искусственно завышенный LCP — игнорируем её.
  const startedHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  let latestLcpMs = 0;
  let lcpReported = startedHidden;

  const pushIfSafe = (
    name: RumMetric['name'],
    rawValue: number,
    target?: EventTarget | null,
  ): void => {
    const pathname = getPathname();
    if (isSensitiveTokenRoute(pathname)) return;
    const value = Math.round(rawValue);
    if (!isValidRumValue(value)) return;
    buffer.push({
      name,
      value,
      rating: classifyRumRating(name, value),
      route: normalizeRumRoute(pathname),
      target: describeRumTarget(target),
    });
  };

  const observeSafe = (
    observeOptions: PerformanceObserverInit & { durationThreshold?: number },
    onEntries: (entries: readonly PerformanceEntry[]) => void,
  ): void => {
    try {
      const obs = new PerformanceObserver((list) => onEntries(list.getEntries()));
      obs.observe(observeOptions);
      observers.push(obs);
    } catch {
      /* браузер не поддерживает конкретный тип PerformanceObserver */
    }
  };

  if (supported.includes('event')) {
    observeSafe(
      { type: 'event', buffered: true, durationThreshold: INP_THRESHOLD_MS },
      (entries) => {
        for (const raw of entries) {
          const entry = raw as PerformanceEventEntryLike;
          if (!entry.interactionId || entry.duration < INP_THRESHOLD_MS) continue;
          pushIfSafe('INP', entry.duration, entry.target);
        }
      },
    );
  }

  if (supported.includes('largest-contentful-paint')) {
    observeSafe({ type: 'largest-contentful-paint', buffered: true }, (entries) => {
      const last = entries[entries.length - 1];
      if (last) latestLcpMs = last.startTime;
    });
  }

  if (supported.includes('long-animation-frame')) {
    observeSafe({ type: 'long-animation-frame', buffered: false }, (entries) => {
      for (const entry of entries) {
        if (entry.duration < LOAF_THRESHOLD_MS) continue;
        pushIfSafe('LOAF', entry.duration);
      }
    });
  }

  const flushOnHide = (): void => {
    if (!lcpReported) {
      // Первое скрытие вкладки финализирует окно LCP (firstHiddenTime), даже если порог не был достигнут.
      lcpReported = true;
      if (latestLcpMs >= LCP_THRESHOLD_MS) {
        pushIfSafe('LCP', latestLcpMs);
      }
    }
    buffer.flush();
  };

  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      flushOnHide();
    }
  };

  window.addEventListener('pagehide', flushOnHide);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  // При смене или завершении сессии очищаем буфер RUM и LCP, чтобы метрики
  // пользователя A не улетели под токеном пользователя B (AUD-005, W16-23).
  const unregisterReset = registerSessionReset(() => {
    buffer.clear();
    latestLcpMs = 0;
    lcpReported = true;
  });

  activeStop = () => {
    unregisterReset();
    window.removeEventListener('pagehide', flushOnHide);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    for (const obs of observers) obs.disconnect();
    buffer.stop();
    activeStop = null;
  };
  return activeStop;
}
