import { firstValueFrom, toArray } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import type { AssistantRepository } from './assistant.repository.js';
import { clampEventSeq, RunBusService } from './run-bus.service.js';

/** Тесты устойчивости RunBusService: парсинг INT4, защита channel.seq и буферизация без потери финала. */
describe('RunBusService hardening', () => {
  it('clampEventSeq безопасно ограничивает INT4 и отсекает NaN/дробные/отрицательные значения', () => {
    expect(clampEventSeq(Number.NaN)).toBe(0);
    expect(clampEventSeq(-10)).toBe(0);
    expect(clampEventSeq(42.9)).toBe(0);
    expect(clampEventSeq(42)).toBe(42);
    expect(clampEventSeq(9_999_999_999)).toBe(2_147_483_647);
  });

  it('высокий Last-Event-ID не отравляет channel.seq и не теряет run.completed в окне replay', async () => {
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });

    const stored: {
      seq: number;
      type: string;
      payload: Record<string, unknown>;
      createdAt: Date;
    }[] = [
      {
        seq: 1,
        type: 'run.started',
        payload: { messageId: 'm1', model: 'm' },
        createdAt: new Date(),
      },
    ];
    const repo = {
      maxEventSeq: vi.fn(async () => stored.at(-1)?.seq ?? 0),
      appendEvent: vi.fn(
        async (_runId: string, seq: number, type: string, payload: Record<string, unknown>) => {
          stored.push({ seq, type, payload, createdAt: new Date() });
        },
      ),
      appendEventAutoSeq: vi.fn(
        async (_runId: string, type: string, payload: Record<string, unknown>) => {
          const seq = (stored.at(-1)?.seq ?? 0) + 1;
          stored.push({ seq, type, payload, createdAt: new Date() });
          return seq;
        },
      ),
      eventsAfter: vi.fn(async (_runId: string, afterSeq: number) => {
        await replayGate;
        return stored.filter((e) => e.seq > afterSeq);
      }),
    } as unknown as AssistantRepository;

    const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() } as never;
    const bus = new RunBusService(repo, logger);
    await bus.open('run-1');

    // Сначала клиент подключается с огромным Last-Event-ID — channel.seq не должен вырасти.
    const probeEventsPromise = firstValueFrom(
      bus.stream('run-1', 999_999, { terminal: false }).pipe(toArray()),
    );
    // Затем нормальный клиент с afterSeq=0; пока eventsAfter ещё ждёт, публикуется run.completed.
    const eventsPromise = firstValueFrom(
      bus.stream('run-1', 0, { terminal: false }).pipe(toArray()),
    );

    // Даём подписке оформиться до публикации терминального события.
    await Promise.resolve();
    await bus.publish('run-1', 'run.completed', {
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: null,
      contextTokens: 15,
    });
    bus.close('run-1');
    releaseReplay();

    const [probeEvents, events] = await Promise.all([probeEventsPromise, eventsPromise]);
    expect(probeEvents).toEqual([]);
    expect(events.map((e) => ({ seq: e.seq, type: e.type }))).toEqual([
      { seq: 1, type: 'run.started' },
      { seq: 2, type: 'run.completed' },
    ]);

    // Публикация вне открытого канала использует атомарный appendEventAutoSeq.
    await bus.publish('run-closed', 'run.cancelled', { workMs: null });
    expect(repo.appendEventAutoSeq).toHaveBeenCalledWith('run-closed', 'run.cancelled', {
      workMs: null,
    });

    // publishDelta в открытом канале отдаёт эфемерную дельту без записи в БД.
    await bus.open('run-delta');
    const deltaPromise = firstValueFrom(
      bus.stream('run-delta', 0, { terminal: false }).pipe(toArray()),
    );
    await Promise.resolve();
    bus.publishDelta('run-delta', 'message.delta', 'Привет');
    bus.close('run-delta');
    const deltaEvents = await deltaPromise;
    expect(deltaEvents).toContainEqual(
      expect.objectContaining({ type: 'message.delta', data: { text: 'Привет' } }),
    );

    bus.onModuleDestroy();
  });
});
