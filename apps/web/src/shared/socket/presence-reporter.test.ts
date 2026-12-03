import { afterEach, describe, expect, it, vi } from 'vitest';
import { REALTIME_EVENTS } from '@nodus/contracts';

import {
  createPresenceReporter,
  PRESENCE_HEARTBEAT_MS,
  type PresenceSocketLike,
} from './presence-reporter.js';

/** Создание контролируемого фейкового сокета для тестов репортера присутствия. */
function makeSocket(connected = true): PresenceSocketLike & {
  connected: boolean;
  emitted: { event: string; payload: { active: boolean } }[];
} {
  const emitted: { event: string; payload: { active: boolean } }[] = [];
  return {
    connected,
    emitted,
    emit(event, payload) {
      emitted.push({ event, payload });
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createPresenceReporter (#772)', () => {
  it('на connect шлёт текущее состояние и держит heartbeat 60 с, пока активно', () => {
    vi.useFakeTimers();
    const socket = makeSocket(true);
    let active = true;
    let notify: (() => void) | null = null;

    const reporter = createPresenceReporter(socket, {
      isActive: () => active,
      subscribe: (fn) => {
        notify = fn;
        return () => {
          notify = null;
        };
      },
    });

    reporter.onConnect();
    expect(socket.emitted).toEqual([
      { event: REALTIME_EVENTS.PRESENCE_ACTIVITY, payload: { active: true } },
    ]);

    // Повторное уведомление attention без смены флага (например, истёк 30-с userActive) не шлёт дубль.
    notify!();
    expect(socket.emitted).toHaveLength(1);

    // Heartbeat через 60 с подтверждает активность.
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS);
    expect(socket.emitted).toHaveLength(2);
    expect(socket.emitted[1]!.payload).toEqual({ active: true });

    // Уход в неактивность мгновенно шлёт active:false и останавливает heartbeat.
    active = false;
    notify!();
    expect(socket.emitted).toHaveLength(3);
    expect(socket.emitted[2]!.payload).toEqual({ active: false });

    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 3);
    expect(socket.emitted).toHaveLength(3);

    // Возврат активности мгновенно шлёт active:true и возобновляет heartbeat.
    active = true;
    notify!();
    expect(socket.emitted).toHaveLength(4);
    expect(socket.emitted[3]!.payload).toEqual({ active: true });

    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS);
    expect(socket.emitted).toHaveLength(5);

    reporter.dispose();
  });

  it('connect в неактивном состоянии сразу шлёт active:false без запуска heartbeat', () => {
    vi.useFakeTimers();
    const socket = makeSocket(true);
    const reporter = createPresenceReporter(socket, {
      isActive: () => false,
      subscribe: () => () => undefined,
    });

    reporter.onConnect();
    expect(socket.emitted).toEqual([
      { event: REALTIME_EVENTS.PRESENCE_ACTIVITY, payload: { active: false } },
    ]);

    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
    expect(socket.emitted).toHaveLength(1);
    reporter.dispose();
  });

  it('onDisconnect гасит heartbeat; повторный onConnect заново отправляет статус', () => {
    vi.useFakeTimers();
    const socket = makeSocket(true);
    const reporter = createPresenceReporter(socket, {
      isActive: () => true,
      subscribe: () => () => undefined,
    });

    reporter.onConnect();
    expect(socket.emitted).toHaveLength(1);

    socket.connected = false;
    reporter.onDisconnect();
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
    expect(socket.emitted).toHaveLength(1);

    socket.connected = true;
    reporter.onConnect();
    expect(socket.emitted).toHaveLength(2);
    expect(socket.emitted[1]!.payload).toEqual({ active: true });

    reporter.dispose();
  });

  it('тик heartbeat при ставшем неактивным флаге шлёт active:false и останавливается', () => {
    vi.useFakeTimers();
    const socket = makeSocket(true);
    let active = true;
    const reporter = createPresenceReporter(socket, {
      isActive: () => active,
      subscribe: () => () => undefined,
    });

    reporter.onConnect();
    active = false;
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS);
    expect(socket.emitted).toEqual([
      { event: REALTIME_EVENTS.PRESENCE_ACTIVITY, payload: { active: true } },
      { event: REALTIME_EVENTS.PRESENCE_ACTIVITY, payload: { active: false } },
    ]);

    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
    expect(socket.emitted).toHaveLength(2);
    reporter.dispose();
  });

  it('dispose отписывается и блокирует дальнейшие отправки', () => {
    vi.useFakeTimers();
    const socket = makeSocket(true);
    const unsub = vi.fn();
    const reporter = createPresenceReporter(socket, {
      isActive: () => true,
      subscribe: () => unsub,
    });

    reporter.onConnect();
    reporter.dispose();
    expect(unsub).toHaveBeenCalledTimes(1);

    reporter.onConnect();
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS * 2);
    expect(socket.emitted).toHaveLength(1);
  });
});
