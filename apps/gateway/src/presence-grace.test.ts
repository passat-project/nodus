import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Server, Socket } from 'socket.io';
import { REALTIME_EVENTS } from '@nodus/contracts';

import { PRESENCE_DISCONNECT_GRACE_MS, PresenceTracker } from './presence.js';
import type { MembershipStore } from './membership.js';

const USER = '00000000-0000-4000-8000-0000000000a1';
const USER_B = '00000000-0000-4000-8000-0000000000b2';
const REF = { id: USER, displayName: 'Тестов Тест', avatarUrl: null };
const REF_B = { id: USER_B, displayName: 'Второй Тест', avatarUrl: null };

function fakeIo() {
  const broadcast: { room: string; type: string; payload: unknown }[] = [];
  const io = {
    to(room: string) {
      return {
        emit(type: string, payload: unknown) {
          broadcast.push({ room, type, payload });
        },
      };
    },
  } as unknown as Server;
  return { io, broadcast };
}

function fakeSocket(id: string, userId: string = USER, presenceActive?: boolean): Socket {
  return {
    id,
    data: { userId },
    handshake: presenceActive === undefined ? { auth: {} } : { auth: { presenceActive } },
    emit: vi.fn(),
    join: vi.fn(async () => undefined),
  } as unknown as Socket;
}

function fakeStore(): MembershipStore {
  const refs: Record<string, typeof REF> = { [USER]: REF, [USER_B]: REF_B };
  return {
    isMember: vi.fn(),
    memberIds: vi.fn(),
    userRef: vi.fn(async (id: string) => refs[id] ?? null),
  };
}

const trackers: PresenceTracker[] = [];
afterEach(() => {
  for (const tracker of trackers.splice(0)) tracker.stop();
  vi.useRealTimers();
});

describe('PresenceTracker: disconnect grace period и handshake presenceActive (#1844)', () => {
  it('grace-окно при разрыве последнего сокета сглаживает реконнект (15-мин auth:reauth) без offline', async () => {
    vi.useFakeTimers();
    const onlineStore = { markOnline: vi.fn(), clearOnline: vi.fn() };
    const { io, broadcast } = fakeIo();
    const tracker = new PresenceTracker(fakeStore(), io, {
      sweepIntervalMs: 0,
      disconnectGraceMs: PRESENCE_DISCONNECT_GRACE_MS,
      onlineStore,
    });
    trackers.push(tracker);

    const s1 = fakeSocket('s1', USER);
    await tracker.connect(s1);
    expect(broadcast).toHaveLength(1);
    expect(onlineStore.markOnline).toHaveBeenCalledTimes(1);

    // Разрыв сокета: статус и Redis-ключ удерживаются в течение grace-окна.
    tracker.disconnect(s1);
    expect(tracker.statusFor(USER)).toBe('online');
    expect(onlineStore.clearOnline).not.toHaveBeenCalled();
    expect(broadcast).toHaveLength(1);

    // Новый коллега в этот момент видит USER в snapshot как online (без дырки).
    const peer = fakeSocket('peer', USER_B);
    await tracker.connect(peer);
    expect(peer.emit).toHaveBeenCalledWith(REALTIME_EVENTS.PRESENCE_SNAPSHOT, {
      entries: expect.arrayContaining([{ user: REF, status: 'online' }]),
    });

    // Переподключение через 3 с (до истечения 12 с): offline так и не рассылался.
    vi.advanceTimersByTime(3_000);
    const s2 = fakeSocket('s2', USER, true);
    await tracker.connect(s2);
    vi.advanceTimersByTime(PRESENCE_DISCONNECT_GRACE_MS + 1_000);
    expect(tracker.statusFor(USER)).toBe('online');
    expect(onlineStore.clearOnline).not.toHaveBeenCalled();

    // После реального закрытия и истечения grace-окна пользователь уходит в offline.
    tracker.disconnect(s2);
    vi.advanceTimersByTime(PRESENCE_DISCONNECT_GRACE_MS);
    await Promise.resolve();
    expect(tracker.statusFor(USER)).toBe('offline');
    expect(onlineStore.clearOnline).toHaveBeenCalledTimes(1);
  });

  it('принудительный disconnect (immediate: true) уводит в offline мгновенно, а реконнект away не мигает зелёным', async () => {
    vi.useFakeTimers();
    const { io, broadcast } = fakeIo();
    const tracker = new PresenceTracker(fakeStore(), io, {
      sweepIntervalMs: 0,
      disconnectGraceMs: PRESENCE_DISCONNECT_GRACE_MS,
    });
    trackers.push(tracker);

    const s1 = fakeSocket('s1', USER, false);
    await tracker.connect(s1);
    expect(tracker.statusFor(USER)).toBe('away');
    expect(broadcast.at(-1)?.payload).toEqual({ user: REF, status: 'away' });

    // Штатный разрыв и быстрый реконнект `away`-клиента не вызывает вспышки `online`.
    tracker.disconnect(s1);
    vi.advanceTimersByTime(2_000);
    const s2 = fakeSocket('s2', USER, false);
    await tracker.connect(s2);
    expect(tracker.statusFor(USER)).toBe('away');
    expect(broadcast).toHaveLength(1);

    // Принудительный отзыв (immediate: true) переводит в offline сразу без 12 с ожидания.
    tracker.disconnect(s2, { immediate: true });
    await Promise.resolve();
    expect(tracker.statusFor(USER)).toBe('offline');
  });

  it('реконнект в grace-окне с presenceActive=false очищает Redis-ключ online, а forceOffline и stop() гасят таймеры', async () => {
    vi.useFakeTimers();
    const onlineStore = { markOnline: vi.fn(), clearOnline: vi.fn() };
    const { io, broadcast } = fakeIo();
    const tracker = new PresenceTracker(fakeStore(), io, {
      sweepIntervalMs: 0,
      disconnectGraceMs: PRESENCE_DISCONNECT_GRACE_MS,
      onlineStore,
    });
    trackers.push(tracker);

    const s1 = fakeSocket('s1', USER, true);
    await tracker.connect(s1);
    expect(onlineStore.markOnline).toHaveBeenCalledTimes(1);

    // Разрыв → grace-окно → реконнект уже с `away`: Redis-ключ online должен очиститься сразу.
    tracker.disconnect(s1);
    const s2 = fakeSocket('s2', USER, false);
    await tracker.connect(s2);
    expect(tracker.statusFor(USER)).toBe('away');
    expect(onlineStore.clearOnline).toHaveBeenCalledTimes(1);
    expect(broadcast.at(-1)?.payload).toEqual({ user: REF, status: 'away' });

    // `forceOffline` в grace-окне (при деактивации без живых сокетов) немедленно уводит в offline.
    tracker.disconnect(s2);
    expect(tracker.statusFor(USER)).toBe('away');
    tracker.forceOffline(USER);
    await Promise.resolve();
    expect(tracker.statusFor(USER)).toBe('offline');
    expect(broadcast.at(-1)?.payload).toEqual({ user: REF, status: 'offline' });

    // После `stop()` разрыв сокета не ставит новых grace-таймеров и не шлёт рассылок.
    const s3 = fakeSocket('s3', USER_B, true);
    await tracker.connect(s3);
    const countBeforeStop = broadcast.length;
    tracker.stop();
    tracker.disconnect(s3);
    vi.advanceTimersByTime(PRESENCE_DISCONNECT_GRACE_MS + 1_000);
    await Promise.resolve();
    expect(broadcast).toHaveLength(countBeforeStop);
  });
});
