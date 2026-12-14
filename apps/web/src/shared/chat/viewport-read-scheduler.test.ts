import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createReadReceiptScheduler } from './viewport-read-scheduler.js';

/** Квитанции просмотров (#102 раунд 2; #770; #1127): троттл-планировщик —
 *  только вперёд от ПОДТВЕРЖДЁННОГО, не чаще раза в THROTTLE_MS, в фоне НЕ
 *  копит наблюдения, flush на уходе отправляет уже увиденное, отказ сервера
 *  возвращается по нарастающей паузе. */
describe('createReadReceiptScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeSuite(canRead: () => boolean = () => true) {
    const sends: number[] = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        done(true);
      },
      throttleMs: 500,
      canRead,
    });
    return { scheduler, sends };
  }

  it('троттл: серия наблюдений в окне 500 мс уходит ОДНОЙ квитанцией (максимальной)', () => {
    const { scheduler, sends } = makeSuite();
    scheduler.observe(3);
    scheduler.observe(5);
    scheduler.observe(4); // назад — не двигает
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([5]);
  });

  it('только вперёд: seq ниже отправленного — тишина (серверный GREATEST не дёргаем)', () => {
    const { scheduler, sends } = makeSuite();
    scheduler.observe(10);
    vi.advanceTimersByTime(500);
    scheduler.observe(7); // проскроллил вверх
    vi.advanceTimersByTime(2000);
    expect(sends).toEqual([10]);
  });

  it('непрерывный скролл: квитанции не чаще раза в 500 мс, растущим seq', () => {
    const { scheduler, sends } = makeSuite();
    scheduler.observe(1);
    vi.advanceTimersByTime(500); // → 1
    scheduler.observe(2);
    vi.advanceTimersByTime(250);
    scheduler.observe(3); // в окне кулдауна — обновляет pending
    vi.advanceTimersByTime(250); // таймер первого observe — стреляет 3
    scheduler.observe(4);
    vi.advanceTimersByTime(500); // → 4
    expect(sends).toEqual([1, 3, 4]);
  });

  it('в фоне observe не копит: без внимания seq не запоминается', () => {
    const attentive = { value: false };
    const { scheduler, sends } = makeSuite(() => attentive.value);
    scheduler.observe(6); // фон — не заметили
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([]);
    // Вернулся и смотрит: следующее наблюдение (даже с бо́льшим seq) — уже квитанция.
    attentive.value = true;
    scheduler.observe(7);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([7]);
  });

  it('внимание ушло между observe и таймером — невыдержанный pending сбрасывается, не утекает на возврат (#1516)', () => {
    const attentive = { value: true };
    const { scheduler, sends } = makeSuite(() => attentive.value);
    scheduler.observe(6);
    attentive.value = false;
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([]); // не отправили в фон и сбросили pending
    attentive.value = true;
    // Новое наблюдение при активном внимании запускает полноценную 500 мс выдержку.
    scheduler.observe(6);
    vi.advanceTimersByTime(499);
    expect(sends).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sends).toEqual([6]);
  });

  it('cancelPending при потере внимания (сворачивание/крестик/blur/idle) сбрасывает pending БЕЗ отправки (#1516)', () => {
    const attentive = { value: true };
    const { scheduler, sends } = makeSuite(() => attentive.value);
    scheduler.observe(8);
    vi.advanceTimersByTime(50); // промелькнуло перед кликом на крестик
    attentive.value = false;
    scheduler.cancelPending();
    vi.advanceTimersByTime(2000);
    expect(sends).toEqual([]);
  });

  it('flush при смене беседы отправляет только при активном внимании и выдержке >= minFlushDwellMs (#1516)', () => {
    const attentive = { value: true };
    const { scheduler, sends } = makeSuite(() => attentive.value);
    // Слишком быстро (50 мс < 250 мс) — мисклик отбрасывается.
    scheduler.observe(4);
    vi.advanceTimersByTime(50);
    scheduler.flush();
    expect(sends).toEqual([]);

    // Посмотрел 300 мс и осознанно сменил беседу (внимание активно) — отправляется.
    scheduler.observe(8);
    vi.advanceTimersByTime(300);
    scheduler.flush();
    expect(sends).toEqual([8]);

    // Потерял внимание до flush — не отправляется даже после выдержки.
    scheduler.observe(9);
    vi.advanceTimersByTime(300);
    attentive.value = false;
    scheduler.flush();
    expect(sends).toEqual([8]);
  });

  it('наблюдение меньшего seq после сброса pending по потере внимания перевзводит таймер при возврате', () => {
    const attentive = { value: true };
    const { scheduler, sends } = makeSuite(() => attentive.value);
    scheduler.observe(5);
    attentive.value = false;
    vi.advanceTimersByTime(500); // fire сбросил невыдержанный pending=5
    attentive.value = true;
    scheduler.observe(4);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([4]);
  });

  it('dispose: накопленное сбрасывается без отправки', () => {
    const { scheduler, sends } = makeSuite();
    scheduler.observe(8);
    scheduler.dispose();
    vi.advanceTimersByTime(2000);
    expect(sends).toEqual([]);
  });

  it('null и пустые наблюдения — тишина', () => {
    const { scheduler, sends } = makeSuite();
    scheduler.observe(null);
    vi.advanceTimersByTime(1000);
    expect(sends).toEqual([]);
  });

  it('дефолтный canRead в jsdom: документ видим — читает', () => {
    const sends: number[] = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        done(true);
      },
      throttleMs: 500,
    });
    scheduler.observe(2);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([2]);
  });

  /** Догон правок (#880): правка старого сообщения не двигает seq, но держит
   *  непрочитанное по edited_at. Квитанция на том же seq гасит правку. */
  it('догон правок: тот же seq при непрочитанном шлёт квитанцию (last_read_at обновится)', () => {
    const sends: number[] = [];
    let unread = 0;
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        done(true);
      },
      throttleMs: 500,
      unread: () => unread,
    });
    unread = 2;
    scheduler.observe(10);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([10]); // прочитали до 10 — сервер ответил: остаток 2
    unread = 3; // прилетела правка сообщения seq<=10 — счётчик вырос
    scheduler.observe(10); // seq не продвинулся, но есть непрочитанное
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([10, 10]); // догон правок тем же seq
    scheduler.observe(10); // число сервера совпадает с кэшем — больше не спамим
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([10, 10]);
  });

  it('без сведений о непрочитанном тот же seq — тишина (прежнее поведение, без спама)', () => {
    const { scheduler, sends } = makeSuite();
    scheduler.observe(10);
    vi.advanceTimersByTime(500);
    scheduler.observe(10);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([10]);
  });

  /** Квитанция в полёте — одна (#1127): увиденное за время полёта не теряется
   *  и уходит сразу после подтверждения, без лишнего троттла. */
  it('в полёте одна квитанция: увиденное за время полёта уходит сразу после подтверждения', () => {
    const sends: number[] = [];
    const acks: Array<(ok: boolean) => void> = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        acks.push(done);
      },
      throttleMs: 500,
    });
    scheduler.observe(5);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([5]); // в полёте
    scheduler.observe(7);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([5]); // вторая не летит рядом с первой
    acks[0]?.(true);
    expect(sends).toEqual([5, 7]); // подтверждение отправило накопленное
  });

  it('отказ сервера: квитанция возвращается по нарастающей паузе, до подтверждения', () => {
    const sends: number[] = [];
    const acks: Array<(ok: boolean) => void> = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        acks.push(done);
      },
      throttleMs: 500,
      random: () => 0.5, // нейтральный джиттер 1.0 для точной проверки базы 1с → 2с
    });
    scheduler.observe(6);
    vi.advanceTimersByTime(500);
    expect(sends).toEqual([6]);

    acks[0]?.(false); // сеть отказала
    vi.advanceTimersByTime(999);
    expect(sends).toEqual([6]);
    vi.advanceTimersByTime(1);
    expect(sends).toEqual([6, 6]); // повтор через секунду

    acks[1]?.(false);
    vi.advanceTimersByTime(1000);
    expect(sends).toHaveLength(2); // пауза выросла вдвое
    vi.advanceTimersByTime(1000);
    expect(sends).toHaveLength(3);

    acks[2]?.(true);
    vi.advanceTimersByTime(60_000);
    expect(sends).toHaveLength(3); // подтверждено — тишина
  });

  it('отказ уже закрытой беседы повторов не порождает', () => {
    const sends: number[] = [];
    const acks: Array<(ok: boolean) => void> = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        acks.push(done);
      },
      throttleMs: 500,
    });
    scheduler.observe(6);
    vi.advanceTimersByTime(500);
    scheduler.dispose(); // беседу закрыли, пока квитанция была в полёте
    acks[0]?.(false);
    vi.advanceTimersByTime(60_000);
    expect(sends).toEqual([6]);
  });

  it('повторный ответ по одной квитанции (done дважды) учёт не ломает', () => {
    const sends: number[] = [];
    const acks: Array<(ok: boolean) => void> = [];
    const scheduler = createReadReceiptScheduler({
      send: (seq, done) => {
        sends.push(seq);
        acks.push(done);
      },
      throttleMs: 500,
    });
    scheduler.observe(6);
    vi.advanceTimersByTime(500);
    acks[0]?.(true);
    acks[0]?.(false); // «ложный отказ» после подтверждения
    vi.advanceTimersByTime(60_000);
    expect(sends).toEqual([6]);
  });
});
