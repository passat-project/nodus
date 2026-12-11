import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { PinoLogger } from 'nestjs-pino';

type EventLoopHistogram = ReturnType<typeof monitorEventLoopDelay>;

/** Снимок задержки цикла событий Node.js за последний интервал наблюдения. */
export interface EventLoopLagSnapshot {
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  sampleIntervalMs: number;
  recordedAt: string;
}

/** Настройки мониторинга задержки цикла событий Node.js. */
export interface EventLoopMonitorOptions {
  /** Интервал снятия и сброса гистограммы (по умолчанию 30 с). */
  sampleIntervalMs?: number;
  /** Порог p99 (мс), начиная с которого пишется предупреждение в лог (по умолчанию 100 мс). */
  warnP99Ms?: number;
  /** Порог max (мс), начиная с которого пишется предупреждение в лог (по умолчанию 250 мс). */
  warnMaxMs?: number;
}

const DEFAULT_SAMPLE_INTERVAL_MS = 30_000;
const DEFAULT_WARN_P99_MS = 100;
const DEFAULT_WARN_MAX_MS = 250;
const NS_PER_MS = 1_000_000;

/** Переводит наносекунды гистограммы `monitorEventLoopDelay` в миллисекунды с округлением до 0.1 мс. */
function nsToMs(ns: number): number {
  if (!Number.isFinite(ns) || ns <= 0) return 0;
  return Math.round((ns / NS_PER_MS) * 10) / 10;
}

/**
 * Self-hosted монитор задержки event loop Node.js (#1432, I11):
 * ловит блокирующие CPU-участки (парсинг, рендер, сжатие, синхронные циклы),
 * которые не видны по отдельным SQL-запросам. Работает локально без внешних
 * сервисов и пишет структурированное предупреждение `event_loop_lag` при
 * превышении порогов.
 */
@Injectable()
export class EventLoopMonitorService implements OnModuleInit, OnModuleDestroy {
  private histogram: EventLoopHistogram | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastSnapshot: EventLoopLagSnapshot | null = null;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(EventLoopMonitorService.name);
  }

  /** Возвращает последний снятый снимок задержки цикла событий. */
  getSnapshot(): EventLoopLagSnapshot | null {
    return this.lastSnapshot;
  }

  /** Запускает сбор гистограммы event loop при старте приложения (кроме NODE_ENV=test). */
  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.start();
  }

  /** Останавливает таймер и освобождает гистограмму при штатном завершении процесса. */
  onModuleDestroy(): void {
    this.stop();
  }

  /** Запускает периодическое измерение задержки цикла событий с заданными порогами. */
  start(options: EventLoopMonitorOptions = {}): void {
    if (this.histogram) return;
    const sampleIntervalMs = options.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
    const warnP99Ms = options.warnP99Ms ?? DEFAULT_WARN_P99_MS;
    const warnMaxMs = options.warnMaxMs ?? DEFAULT_WARN_MAX_MS;

    this.histogram = monitorEventLoopDelay({ resolution: 20 });
    this.histogram.enable();

    this.timer = setInterval(() => {
      this.collectSample(sampleIntervalMs, warnP99Ms, warnMaxMs);
    }, sampleIntervalMs);
    this.timer.unref();
  }

  /** Останавливает сбор метрик и таймер. */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.histogram) {
      this.histogram.disable();
      this.histogram = null;
    }
  }

  /** Снимает текущий интервал гистограммы, сбрасывает её и при превышении порога логирует warning. */
  collectSample(
    sampleIntervalMs = DEFAULT_SAMPLE_INTERVAL_MS,
    warnP99Ms = DEFAULT_WARN_P99_MS,
    warnMaxMs = DEFAULT_WARN_MAX_MS,
  ): EventLoopLagSnapshot | null {
    if (!this.histogram) return null;
    const snapshot: EventLoopLagSnapshot = {
      p95Ms: nsToMs(this.histogram.percentile(95)),
      p99Ms: nsToMs(this.histogram.percentile(99)),
      maxMs: nsToMs(this.histogram.max),
      sampleIntervalMs,
      recordedAt: new Date().toISOString(),
    };
    this.histogram.reset();
    this.lastSnapshot = snapshot;

    if (snapshot.p99Ms >= warnP99Ms || snapshot.maxMs >= warnMaxMs) {
      this.logger.warn(
        {
          event: 'event_loop_lag',
          p95Ms: snapshot.p95Ms,
          p99Ms: snapshot.p99Ms,
          maxMs: snapshot.maxMs,
          sampleIntervalMs,
        },
        'Обнаружена повышенная задержка цикла событий Node.js',
      );
    }
    return snapshot;
  }
}
