import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Server, Socket } from 'socket.io';
import { REALTIME_EVENTS } from '@nodus/contracts';

import { PRESENCE_ROOM } from './rooms.js';
import { PRESENCE_AWAY_AFTER_MS, PRESENCE_SWEEP_INTERVAL_MS, PresenceTracker } from './presence.js';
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

function fakeStore(
  refs: Record<string, typeof REF | null> = { [USER]: REF, [USER_B]: REF_B },
): MembershipStore {
  return {
    isMember: vi.fn(),
    memberIds: vi.fn(),
    userRef: vi.fn(async (id: string) => refs[id] ?? null),
  };
}

const trackers: PresenceTracker[] = [];
function createTracker(
  store: MembershipStore,
  io: Server,
  options?: ConstructorParameters<typeof PresenceTracker>[2],
): PresenceTracker {
  const tracker = new PresenceTracker(store, io, { disconnectGraceMs: 0, ...options });
  trackers.push(tracker);
  return tracker;
}

afterEach(() => {
  for (const tracker of trackers.splice(0)) {
    tracker.stop();
  }
  vi.useRealTimers();
});

describe('PresenceTracker', () => {
  it('первое соединение: snapshot сокету + broadcast online', async () => {
    const { io, broadcast } = fakeIo();
    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    const socket = fakeSocket('s1');

    await tracker.connect(socket);

    expect(socket.join).toHaveBeenCalledWith(PRESENCE_ROOM);
    expect(socket.emit).toHaveBeenCalledWith(REALTIME_EVENTS.PRESENCE_SNAPSHOT, {
      entries: [{ user: REF, status: 'online' }],
    });
    expect(broadcast).toEqual([
      {
        room: PRESENCE_ROOM,
        type: REALTIME_EVENTS.PRESENCE_UPDATED,
        payload: { user: REF, status: 'online' },
      },
    ]);
  });

  it('второй сокет того же пользователя не транслирует online повторно', async () => {
    const { io, broadcast } = fakeIo();
    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    await tracker.connect(fakeSocket('s1'));
    await tracker.connect(fakeSocket('s2'));

    expect(broadcast).toHaveLength(1);
  });

  it('presence.activity переключает online ↔ away без дубликатов (#772)', async () => {
    const { io, broadcast } = fakeIo();
    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    const s1 = fakeSocket('s1');
    await tracker.connect(s1);
    expect(broadcast).toHaveLength(1);

    // Повторный active:true (heartbeat) не шлёт дубликат online.
    expect(tracker.handleActivity(s1, { active: true })).toBe(true);
    expect(broadcast).toHaveLength(1);

    // active:false переводит в away.
    expect(tracker.handleActivity(s1, { active: false })).toBe(true);
    await vi.waitFor(() => expect(broadcast).toHaveLength(2));
    expect(broadcast[1]!.payload).toEqual({ user: REF, status: 'away' });

    // Повторный active:false не шлёт дубликат away.
    expect(tracker.handleActivity(s1, { active: false })).toBe(true);
    await Promise.resolve();
    expect(broadcast).toHaveLength(2);

    // Возврат активности переводит обратно в online.
    expect(tracker.handleActivity(s1, { active: true })).toBe(true);
    await vi.waitFor(() => expect(broadcast).toHaveLength(3));
    expect(broadcast[2]!.payload).toEqual({ user: REF, status: 'online' });
  });

  it('два устройства: любое активное = online, все неактивны = away, закрытие всех = offline', async () => {
    const { io, broadcast } = fakeIo();
    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    const s1 = fakeSocket('s1');
    const s2 = fakeSocket('s2');
    await tracker.connect(s1);
    await tracker.connect(s2);
    expect(broadcast).toHaveLength(1);

    // Второе устройство свернули — первое ещё активно, статус остаётся online.
    tracker.handleActivity(s2, { active: false });
    expect(tracker.statusFor(USER)).toBe('online');
    expect(broadcast).toHaveLength(1);

    // Активное устройство закрыли — осталось неактивное s2 → переход online → away.
    tracker.disconnect(s1);
    expect(tracker.statusFor(USER)).toBe('away');
    await vi.waitFor(() => expect(broadcast).toHaveLength(2));
    expect(broadcast[1]!.payload).toEqual({ user: REF, status: 'away' });

    // Подключение третьего (активного) устройства поднимает статус away → online.
    const s3 = fakeSocket('s3');
    await tracker.connect(s3);
    expect(tracker.statusFor(USER)).toBe('online');
    expect(broadcast).toHaveLength(3);
    expect(broadcast[2]!.payload).toEqual({ user: REF, status: 'online' });

    // Оба оставшихся устройства неактивны → away; затем закрыты → offline.
    tracker.handleActivity(s3, { active: false });
    await vi.waitFor(() => expect(broadcast).toHaveLength(4));
    expect(broadcast[3]!.payload).toEqual({ user: REF, status: 'away' });

    tracker.disconnect(s2);
    expect(tracker.statusFor(USER)).toBe('away');
    expect(broadcast).toHaveLength(4);

    tracker.disconnect(s3);
    expect(tracker.statusFor(USER)).toBe('offline');
    await vi.waitFor(() => expect(broadcast).toHaveLength(5));
    expect(broadcast[4]!.payload).toEqual({ user: REF, status: 'offline' });
  });

  it('таймер sweep переводит в away через 5 минут без активности; heartbeat продлевает online', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { io, broadcast } = fakeIo();
    const tracker = createTracker(fakeStore(), io);
    const s1 = fakeSocket('s1');
    await tracker.connect(s1);
    expect(broadcast).toHaveLength(1);

    // Через 4 минуты пришёл heartbeat — пользователь всё ещё online.
    vi.advanceTimersByTime(4 * 60_000);
    tracker.handleActivity(s1, { active: true });
    vi.advanceTimersByTime(2 * 60_000);
    expect(tracker.statusFor(USER)).toBe('online');
    expect(broadcast).toHaveLength(1);

    // Ещё 3 минуты + один тик sweep → 5 минут без активности истекли, broadcast away.
    vi.advanceTimersByTime(PRESENCE_AWAY_AFTER_MS - 2 * 60_000 + PRESENCE_SWEEP_INTERVAL_MS);
    await vi.waitFor(() => expect(broadcast).toHaveLength(2));
    expect(tracker.statusFor(USER)).toBe('away');
    expect(broadcast[1]!.payload).toEqual({ user: REF, status: 'away' });

    // Следующие тики sweep не шлют дубликатов away.
    vi.advanceTimersByTime(PRESENCE_SWEEP_INTERVAL_MS * 3);
    await Promise.resolve();
    expect(broadcast).toHaveLength(2);
  });

  it('snapshot включает и online, и away пользователей', async () => {
    const { io } = fakeIo();
    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    const sA = fakeSocket('sA', USER);
    await tracker.connect(sA);
    tracker.handleActivity(sA, { active: false });

    const sB = fakeSocket('sB', USER_B);
    await tracker.connect(sB);

    expect(sB.emit).toHaveBeenCalledWith(REALTIME_EVENTS.PRESENCE_SNAPSHOT, {
      entries: [
        { user: REF, status: 'away' },
        { user: REF_B, status: 'online' },
      ],
    });
  });

  it('синхронная регистрация register сохраняет ранний active:false до завершения async connect', async () => {
    const { io, broadcast } = fakeIo();
    let releaseJoin: (() => void) | null = null;
    const s1 = fakeSocket('s1');
    s1.join = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseJoin = resolve;
        }),
    ) as unknown as Socket['join'];

    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    tracker.register(s1);
    const connectPromise = tracker.connect(s1);

    // Клиент сразу прислал active:false, пока connect ещё ждёт join.
    expect(tracker.handleActivity(s1, { active: false })).toBe(true);
    await vi.waitFor(() => expect(broadcast).toHaveLength(1));
    expect(broadcast[0]!.payload).toEqual({ user: REF, status: 'away' });

    releaseJoin!();
    await connectPromise;

    // connect не перебивает away ложным online и отдаёт snapshot с away.
    expect(broadcast).toHaveLength(1);
    expect(s1.emit).toHaveBeenCalledWith(REALTIME_EVENTS.PRESENCE_SNAPSHOT, {
      entries: [{ user: REF, status: 'away' }],
    });
  });

  it('disconnect во время async connect не рассылает призрачный online', async () => {
    const { io, broadcast } = fakeIo();
    let releaseJoin: (() => void) | null = null;
    const s1 = fakeSocket('s1');
    s1.join = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseJoin = resolve;
        }),
    ) as unknown as Socket['join'];

    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    tracker.register(s1);
    const connectPromise = tracker.connect(s1);

    tracker.disconnect(s1);
    releaseJoin!();
    await connectPromise;

    expect(tracker.statusFor(USER)).toBe('offline');
    expect(broadcast).toHaveLength(0);
    expect(s1.emit).not.toHaveBeenCalled();
  });

  it('невалидный payload, неизвестный сокет и антифлуд корректно отбрасываются', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { io } = fakeIo();
    const tracker = createTracker(fakeStore(), io, { sweepIntervalMs: 0 });
    const unknown = fakeSocket('unknown');
    expect(tracker.handleActivity(unknown, { active: true })).toBe(false);

    const s1 = fakeSocket('s1');
    const s2 = fakeSocket('s2');
    await tracker.connect(s1);
    await tracker.connect(s2);
    expect(tracker.handleActivity(s1, { active: 'yes' })).toBe(false);
    expect(tracker.handleActivity(s1, null)).toBe(false);

    // Антифлуд на уровне userId: 20 событий суммарно по всем сокетам в окне 10 с проходят, 21-е режется.
    for (let i = 0; i < 20; i += 1) {
      const sock = i % 2 === 0 ? s1 : s2;
      expect(tracker.handleActivity(sock, { active: i % 2 === 0 })).toBe(true);
    }
    expect(tracker.handleActivity(s1, { active: true })).toBe(false);
    expect(tracker.handleActivity(s2, { active: true })).toBe(false);

    // После смены окна события снова принимаются.
    vi.advanceTimersByTime(10_001);
    expect(tracker.handleActivity(s2, { active: true })).toBe(true);
  });

  it('если профиль недоступен (userRef=null), сокет удаляется и не висит призраком', async () => {
    const { io, broadcast } = fakeIo();
    const tracker = createTracker(fakeStore({ [USER]: null }), io, { sweepIntervalMs: 0 });
    const s1 = fakeSocket('s1');
    await tracker.connect(s1);

    expect(tracker.statusFor(USER)).toBe('offline');
    expect(broadcast).toHaveLength(0);
  });

  it('snapshot использует пакетный userRefs вместо поштучного userRef (#1431)', async () => {
    const { io } = fakeIo();
    const userRefs = vi.fn(async (ids: readonly string[]) => {
      const map = new Map<string, typeof REF>();
      for (const id of ids) {
        if (id === USER) map.set(id, REF);
        if (id === USER_B) map.set(id, REF_B);
      }
      return map;
    });
    const store: MembershipStore = { ...fakeStore(), userRefs };
    const tracker = createTracker(store, io, { sweepIntervalMs: 0 });
    await tracker.connect(fakeSocket('s1', USER));
    const s2 = fakeSocket('s2', USER_B);
    await tracker.connect(s2);

    expect(userRefs).toHaveBeenCalledWith([USER, USER_B]);
    expect(s2.emit).toHaveBeenCalledWith(REALTIME_EVENTS.PRESENCE_SNAPSHOT, {
      entries: [
        { user: REF, status: 'online' },
        { user: REF_B, status: 'online' },
      ],
    });
  });

  it('зеркалит online в PresenceOnlineStore с троттлингом 30 с и сбрасывает окно при disconnect (#1624)', async () => {
    let clock = 100_000;
    const onlineStore = { markOnline: vi.fn(), clearOnline: vi.fn() };
    const { io } = fakeIo();
    const tracker = createTracker(fakeStore(), io, {
      sweepIntervalMs: 0,
      now: () => clock,
      onlineStore,
    });

    const s1 = fakeSocket('s1', USER);
    await tracker.connect(s1);
    expect(onlineStore.markOnline).toHaveBeenCalledTimes(1);
    expect(onlineStore.markOnline).toHaveBeenLastCalledWith(USER, 150);

    // Через 10 с (< 30 с) повторный heartbeat не бьёт в Redis.
    clock += 10_000;
    tracker.handleActivity(s1, { active: true });
    expect(onlineStore.markOnline).toHaveBeenCalledTimes(1);

    // Через ещё 25 с (итого 35 с >= 30 с) TTL продлевается.
    clock += 25_000;
    tracker.handleActivity(s1, { active: true });
    expect(onlineStore.markOnline).toHaveBeenCalledTimes(2);

    // Disconnect сразу чистит ключ и сбрасывает окно троттлинга.
    clock += 5_000;
    tracker.disconnect(s1);
    expect(onlineStore.clearOnline).toHaveBeenCalledTimes(1);
    expect(onlineStore.clearOnline).toHaveBeenLastCalledWith(USER);

    // Быстрый реконнект через 2 с (< 30 с) немедленно восстанавливает ключ в Redis.
    clock += 2_000;
    await tracker.connect(fakeSocket('s2', USER));
    expect(onlineStore.markOnline).toHaveBeenCalledTimes(3);
  });
});
