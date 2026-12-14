import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createReadReceiptScheduler,
  type ReadReceiptSendOutcome,
} from './viewport-read-scheduler.js';

/**
 * Надёжность ретраев и таймеров планировщика квитанций (#1127, #1516):
 * сохранность `retryPending` при `cancelPending()`, очистка активного `timer`
 * в `firePending()`, ±20% джиттер, потолок попыток и остановка на 4xx (`abort`).
 */
describe('createReadReceiptScheduler: ретраи и таймеры (#1516)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('отказ сервера → потеря внимания (cancelPending) → retryTimer всё равно досылает подтверждённую квитанцию', () => {
    const attentive = { value: true };
    const sends: number[] = [];
    const acks: Array<(ok: ReadReceiptSendOutcome) => void> = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        acks.push(done);
      },
      throttleMs: 500,
      canRead: () => attentive.value,
      random: () => 0.5,
    });
    scheduler.observe(6);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([6]);

    // Сервер отказал; до ретрая пользователь увидел ещё 8 (не выдержал) и свернул окно.
    acks[0]?.(false);
    scheduler.observe(8);
    attentive.value = false;
    scheduler.cancelPending();

    // По таймеру ретрая досылается только подтверждённое ранее 6, а не 8.
    vi.advanceTimersByTime(1000);
    expect(sends).toEqual([6, 6]);
    acks[1]?.(true);
    vi.advanceTimersByTime(60_000);
    expect(sends).toEqual([6, 6]);
  });

  it('observe во время полёта + settle(true) не оставляет осиротевший timer, пробивающий 500 мс троттл', () => {
    const sends: number[] = [];
    const acks: Array<(ok: ReadReceiptSendOutcome) => void> = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        acks.push(done);
      },
      throttleMs: 500,
    });
    scheduler.observe(5);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([5]);

    // Во время полёта 5 приходит observe(7) (заводится 500 мс timer), через 100 мс 5 подтверждается.
    scheduler.observe(7);
    vi.advanceTimersByTime(100);
    acks[0]?.(true);
    expect(sends).toEqual([5, 7]);

    // 7 подтверждается, приходит observe(8): должно выждать полные 500 мс, а не 400 мс от старого таймера.
    acks[1]?.(true);
    scheduler.observe(8);
    vi.advanceTimersByTime(450);
    expect(sends).toEqual([5, 7]);
    vi.advanceTimersByTime(50);
    expect(sends).toEqual([5, 7, 8]);
  });

  it('джиттер ±20%, потолок maxRetries и перманентный abort (4xx) не плодят бесконечные повторы', () => {
    const sends: number[] = [];
    const acks: Array<(ok: ReadReceiptSendOutcome) => void> = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        acks.push(done);
      },
      throttleMs: 500,
      maxRetries: 2,
      random: () => 0, // минимальный джиттер 0.8 → 800 мс и 1600 мс
    });
    scheduler.observe(6);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([6]);

    acks[0]?.(false);
    vi.advanceTimersByTime(799);
    expect(sends).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sends).toHaveLength(2);

    acks[1]?.(false);
    vi.advanceTimersByTime(1600);
    expect(sends).toHaveLength(3);

    acks[2]?.(false); // 3-я неудача превышает maxRetries=2 — остановка
    vi.advanceTimersByTime(60_000);
    expect(sends).toHaveLength(3);

    // Перманентный отказ 'abort' (403/404) не повторяется и не сдвигает ackedSeq.
    scheduler.observe(9);
    vi.advanceTimersByTime(500);
    expect(sends).toHaveLength(4);
    acks[3]?.('abort');
    vi.advanceTimersByTime(60_000);
    expect(sends).toHaveLength(4);
  });
});
