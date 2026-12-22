import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Observable, Subject } from 'rxjs';
import type { AssistantRunEventType } from '@nodus/contracts';

import { AssistantRepository, type EventRow } from './assistant.repository.js';

/** Событие прогона как его видит клиент (SSE `id` = seq). */
export interface RunEvent {
  seq: number;
  type: AssistantRunEventType;
  data: Record<string, unknown>;
  createdAt: string;
}

/** Терминальные события закрывают поток: дальше подписка только читает БД. */
const TERMINAL_EVENTS: ReadonlySet<AssistantRunEventType> = new Set([
  'run.completed',
  'run.error',
  'run.cancelled',
]);

/** TTL осиротевших каналов шины (15 мин): защита от утечки Map, если ранний stream() не дождался run. */
const ORPHAN_CHANNEL_TTL_MS = 15 * 60_000;
/** Интервал периодической очистки осиротевших каналов. */
const SWEEP_INTERVAL_MS = 60_000;
/** Верхний предел одновременно открытых каналов в памяти. */
const MAX_CHANNELS = 500;
/** Максимальное валидное значение `seq` (PostgreSQL INT4). */
export const MAX_EVENT_SEQ = 2_147_483_647;

interface Channel {
  subject: Subject<RunEvent>;
  seq: number;
  createdAtMs: number;
  openedByRun: boolean;
}

/**
 * Рантайм-шина событий прогона (ADR-0043 п. 6): поток в браузер + журнал в БД
 * для восстановления по `Last-Event-ID`.
 *
 * Инварианты:
 * - клиентский `Last-Event-ID` никогда не мутирует внутренний счётчик `channel.seq`;
 * - `stream()` подписывается на `channel.subject` ДО чтения `eventsAfter()` с буферизацией,
 *   исключая потерю событий (включая терминальные) в окне SQL-запроса;
 * - в живом канале `subject.next(event)` вызывается синхронно при выделении `seq`,
 *   гарантируя строгую монотонность порядка относительно `publishDelta()`.
 */
@Injectable()
export class RunBusService implements OnModuleDestroy {
  private readonly channels = new Map<string, Channel>();
  /** Per-run очередь записей в БД: гарантирует порядок `appendEvent` → `appendEventAutoSeq` без `P2002`. */
  private readonly writeQueues = new Map<string, Promise<unknown>>();
  private readonly sweepTimer: NodeJS.Timeout;

  constructor(
    private readonly repo: AssistantRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RunBusService.name);
    this.sweepTimer = setInterval(() => this.sweepOrphanChannels(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    clearInterval(this.sweepTimer);
    for (const [id, channel] of this.channels) {
      this.channels.delete(id);
      channel.subject.complete();
    }
  }

  /** Открыть канал прогона (продолжение нумерации — от последнего seq в БД). */
  async open(runId: string): Promise<void> {
    this.sweepOrphanChannels();
    await this.writeQueues.get(runId)?.catch(() => undefined);
    const start = await this.repo.maxEventSeq(runId);
    const existing = this.channels.get(runId);
    if (existing) {
      // Ранний подписчик уже создал канал — не заменяем subject и не понижаем seq.
      existing.seq = Math.max(existing.seq, start);
      existing.createdAtMs = Date.now();
      existing.openedByRun = true;
      return;
    }
    this.evictIfFull();
    this.channels.set(runId, {
      subject: new Subject<RunEvent>(),
      seq: start,
      createdAtMs: Date.now(),
      openedByRun: true,
    });
  }

  isLive(runId: string): boolean {
    return this.channels.has(runId);
  }

  /**
   * Опубликовать событие: `persist` — сохранить веху в журнал прогона.
   * В живом канале отправка в `subject` выполняется синхронно до `await` БД,
   * чтобы `publishDelta` не обгонял вехи; вне канала `seq` выделяется атомарно в БД.
   */
  async publish(
    runId: string,
    type: AssistantRunEventType,
    data: Record<string, unknown>,
    options: { persist?: boolean } = {},
  ): Promise<RunEvent> {
    const channel = this.channels.get(runId);
    const shouldPersist = options.persist !== false;

    if (channel && channel.openedByRun) {
      const seq = ++channel.seq;
      const event: RunEvent = { seq, type, data, createdAt: new Date().toISOString() };
      channel.subject.next(event);
      if (shouldPersist) {
        await this.enqueuePersist(runId, async () => {
          try {
            await this.repo.appendEvent(runId, seq, type, data);
          } catch (error) {
            this.logger.error({ err: error, runId, type }, 'Run event persist failed');
          }
        });
      }
      if (TERMINAL_EVENTS.has(type)) this.close(runId);
      return event;
    }

    const seq = await this.enqueuePersist(runId, async () => {
      if (shouldPersist) {
        try {
          if (typeof this.repo.appendEventAutoSeq === 'function') {
            return await this.repo.appendEventAutoSeq(runId, type, data);
          }
          const nextSeq = (await this.repo.maxEventSeq(runId)) + 1;
          await this.repo.appendEvent(runId, nextSeq, type, data);
          return nextSeq;
        } catch (error) {
          this.logger.error({ err: error, runId, type }, 'Run event persist failed');
        }
      }
      return (await this.repo.maxEventSeq(runId).catch(() => 0)) + 1;
    });
    const event: RunEvent = { seq, type, data, createdAt: new Date().toISOString() };
    const earlyChannel = this.channels.get(runId);
    if (earlyChannel) {
      earlyChannel.seq = Math.max(earlyChannel.seq, seq);
      earlyChannel.subject.next(event);
      if (TERMINAL_EVENTS.has(type)) this.close(runId);
    }
    return event;
  }

  /** Сериализует операции записи журнала прогона по `runId` и очищает хвост очереди. */
  private enqueuePersist<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(runId) ?? Promise.resolve();
    const current = prev.catch(() => undefined).then(task);
    const tracked = current.finally(() => {
      if (this.writeQueues.get(runId) === tracked) {
        this.writeQueues.delete(runId);
      }
    });
    this.writeQueues.set(runId, tracked);
    return current;
  }

  /** Синхронная публикация дельт: без записи в БД и без await в горячем пути. */
  publishDelta(runId: string, type: AssistantRunEventType, text: string): void {
    const channel = this.channels.get(runId);
    if (!channel) return;
    const seq = ++channel.seq;
    channel.subject.next({ seq, type, data: { text }, createdAt: new Date().toISOString() });
  }

  /**
   * Поток прогона: подписка на живой `Subject` выполняется ДО `eventsAfter()`,
   * буферизуя приходящие за время SQL-запроса события, чтобы не потерять
   * ни дельты, ни терминальные события (`run.completed`/`run.error`/`run.cancelled`).
   */
  stream(runId: string, lastEventId: number, options: { terminal: boolean }): Observable<RunEvent> {
    const safeLastEventId = clampEventSeq(lastEventId);

    return new Observable<RunEvent>((subscriber) => {
      this.sweepOrphanChannels();
      // Создаём ранний канал только в момент реальной подписки: если сокет закрыт до subscribe(),
      // teardown не нужен и осиротевший канал не появляется в Map.
      if (!this.channels.has(runId) && !options.terminal) {
        this.evictIfFull();
        this.channels.set(runId, {
          subject: new Subject<RunEvent>(),
          seq: 0,
          createdAtMs: Date.now(),
          openedByRun: false,
        });
      }
      const channel = this.channels.get(runId);
      let unsubscribed = false;
      let replaying = true;
      let lastSeq = safeLastEventId;
      let liveCompleted = false;
      let sawTerminalInDb = false;
      const buffered: RunEvent[] = [];

      const liveSub = channel
        ? channel.subject.subscribe({
            next: (event) => {
              if (unsubscribed) return;
              if (replaying) {
                buffered.push(event);
                return;
              }
              if (event.seq > lastSeq) {
                lastSeq = event.seq;
                subscriber.next(event);
              }
            },
            complete: () => {
              liveCompleted = true;
              if (!replaying && !unsubscribed) {
                subscriber.complete();
              }
            },
          })
        : null;

      void (async () => {
        try {
          const rows = await this.repo.eventsAfter(runId, safeLastEventId);
          if (unsubscribed) return;
          for (const row of rows) {
            const event = toRunEvent(row);
            if (TERMINAL_EVENTS.has(event.type)) sawTerminalInDb = true;
            if (event.seq > lastSeq) {
              lastSeq = event.seq;
              subscriber.next(event);
            }
          }
          for (const event of buffered) {
            if (unsubscribed) return;
            if (event.seq > lastSeq) {
              lastSeq = event.seq;
              subscriber.next(event);
            }
          }
          buffered.length = 0;
          replaying = false;

          if (!channel || liveCompleted || sawTerminalInDb) {
            // Добираем хвост из БД на случай событий, записанных между первым запросом и закрытием канала.
            if (liveCompleted) {
              const tail = await this.repo.eventsAfter(runId, lastSeq);
              if (!unsubscribed) {
                for (const row of tail) {
                  const event = toRunEvent(row);
                  if (event.seq > lastSeq) {
                    lastSeq = event.seq;
                    subscriber.next(event);
                  }
                }
              }
            }
            if (!unsubscribed) subscriber.complete();
          }
        } catch (error) {
          if (!unsubscribed) subscriber.error(error);
        }
      })();

      return () => {
        unsubscribed = true;
        liveSub?.unsubscribe();
        // Если ранний канал (без активного прогона) лишился последнего подписчика — освобождаем память сразу.
        const current = this.channels.get(runId);
        if (current && !current.openedByRun && !current.subject.observed) {
          this.channels.delete(runId);
          current.subject.complete();
        }
      };
    });
  }

  /** Закрыть канал: подписчики получают complete, память освобождается. */
  close(runId: string): void {
    const channel = this.channels.get(runId);
    if (!channel) return;
    this.channels.delete(runId);
    channel.subject.complete();
  }

  /** Снимает протухшие каналы, оставшиеся без терминального события. */
  private sweepOrphanChannels(): void {
    const cutoff = Date.now() - ORPHAN_CHANNEL_TTL_MS;
    for (const [id, channel] of this.channels) {
      if (channel.createdAtMs < cutoff) {
        this.channels.delete(id);
        channel.subject.complete();
      }
    }
  }

  /** Вытесняет самые старые ранние каналы без прогона при достижении потолка Map. */
  private evictIfFull(): void {
    if (this.channels.size < MAX_CHANNELS) return;
    for (const [id, channel] of this.channels) {
      if (!channel.openedByRun) {
        this.channels.delete(id);
        channel.subject.complete();
        if (this.channels.size < MAX_CHANNELS) return;
      }
    }
  }
}

/** Ограничивает клиентский `lastEventId` строгим диапазоном неотрицательного PostgreSQL INT4. */
export function clampEventSeq(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) return 0;
  return Math.min(value, MAX_EVENT_SEQ);
}

function toRunEvent(row: EventRow): RunEvent {
  return {
    seq: row.seq,
    type: row.type as AssistantRunEventType,
    data: (row.payload ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
  };
}
