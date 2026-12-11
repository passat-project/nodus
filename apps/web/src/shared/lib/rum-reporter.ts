import type { RumMetric, RumRating } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

/** Порог фиксации медленного взаимодействия (INP, мс). */
const INP_THRESHOLD_MS = 200;
/** Порог фиксации медленного LCP (мс). */
const LCP_THRESHOLD_MS = 2_500;
/** Порог фиксации длинного кадра анимации (LoAF, мс). */
const LOAF_THRESHOLD_MS = 150;
/** Максимальный размер буфера до принудительной отправки. */
const MAX_BUFFER_SIZE = 10;
/** Период фоновой отправки накопленного буфера (мс). */
const FLUSH_INTERVAL_MS = 15_000;

const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT_RE = /^\d{4,}$/;
const SAFE_TARGET_TOKEN_RE = /^[a-zA-Z0-9_-]{1,40}$/;

/**
 * Нормализует путь URL для RUM: убирает query/hash, заменяет UUID и длинные
 * числовые идентификаторы на `:id`, ограничивает длину 120 символами.
 */
export function normalizeRumRoute(rawPath: string): string {
  const withoutHash = rawPath.split('#')[0] ?? '/';
  const withoutQuery = withoutHash.split('?')[0] ?? '/';
  const cleaned = withoutQuery
    .split('/')
    .map((segment) => {
      if (!segment) return '';
      if (UUID_SEGMENT_RE.test(segment) || NUMERIC_SEGMENT_RE.test(segment)) return ':id';
      return segment.replace(/[^a-zA-Z0-9_-]/g, '');
    })
    .filter(Boolean);
  const route = `/${cleaned.join('/')}`;
  return route.slice(0, 120) || '/';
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
  /** Возвращает текущий Bearer access-токен (при null батч отбрасывается). */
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
 * Не ретраит ошибки сети и не вмешивается в UX.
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

  /** Добавляет метрику в буфер и отправляет пакет при достижении лимита. */
  push(metric: RumMetric): void {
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
function defaultSendRum(metrics: RumMetric[], token: string): void {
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
  let latestLcpMs = 0;
  let lcpReported = false;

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
          buffer.push({
            name: 'INP',
            value: Math.round(entry.duration),
            rating: classifyRumRating('INP', entry.duration),
            route: normalizeRumRoute(getPathname()),
            target: describeRumTarget(entry.target),
          });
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
        buffer.push({
          name: 'LOAF',
          value: Math.round(entry.duration),
          rating: classifyRumRating('LOAF', entry.duration),
          route: normalizeRumRoute(getPathname()),
        });
      }
    });
  }

  const flushOnHide = (): void => {
    if (!lcpReported && latestLcpMs >= LCP_THRESHOLD_MS) {
      lcpReported = true;
      buffer.push({
        name: 'LCP',
        value: Math.round(latestLcpMs),
        rating: classifyRumRating('LCP', latestLcpMs),
        route: normalizeRumRoute(getPathname()),
      });
    }
    buffer.flush();
  };

  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') flushOnHide();
  };

  window.addEventListener('pagehide', flushOnHide);
  document.addEventListener('visibilitychange', onVisibilityChange);

  activeStop = () => {
    window.removeEventListener('pagehide', flushOnHide);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    for (const obs of observers) obs.disconnect();
    buffer.stop();
    activeStop = null;
  };
  return activeStop;
}
