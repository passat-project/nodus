import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { Redis } from 'ioredis';
import { DOMAIN_EVENTS_STREAM, type RealtimeEnvelope } from '@nodus/contracts';

import { ChatEventsConsumer } from './fanout.js';
import type { MembershipStore } from './membership.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER_A = '00000000-0000-4000-8000-0000000000a1';

/** io.to(room).emit(type, envelope) → список [room, type]. */
function fakeIo() {
  const calls: { room: string; type: string; envelope: RealtimeEnvelope }[] = [];
  const io = {
    to(room: string) {
      return {
        emit(type: string, envelope: RealtimeEnvelope) {
          calls.push({ room, type, envelope });
        },
      };
    },
  } as unknown as Server;
  return { io, calls };
}

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-09-25T00:00:00.000Z' };
}

function fakeRedis(
  overrides: Partial<
    Record<'xautoclaim' | 'xinfo' | 'xgroup' | 'xreadgroup' | 'xack' | 'status', unknown>
  > = {},
) {
  return {
    status: 'ready',
    xautoclaim: vi.fn(async () => ['0-0', [], []]),
    xinfo: vi.fn(async () => []),
    xgroup: vi.fn(async () => 0),
    xack: vi.fn(async () => 1),
    xreadgroup: vi.fn(async () => null),
    ...overrides,
  };
}

describe('ChatEventsConsumer.runMaintenance', () => {
  it('брошенная pending-запись перехватывается, маршрутизируется и ACK-ается', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn(),
      memberIds: vi.fn(async () => [USER_A]),
      userRef: vi.fn(),
    };
    const raw = JSON.stringify(envelope('chat.message_sent', { conversationId: CONV }));
    const redis = fakeRedis({
      xautoclaim: vi.fn(async () => ['0-0', [['1-0', ['envelope', raw]]], []]),
    });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });

    await consumer.runMaintenance();

    expect(redis.xautoclaim).toHaveBeenCalledWith(
      DOMAIN_EVENTS_STREAM,
      'g',
      `gateway-${process.pid}`,
      60_000,
      '0-0',
      'COUNT',
      100,
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`]);
    expect(redis.xack).toHaveBeenCalledWith(DOMAIN_EVENTS_STREAM, 'g', '1-0');
  });

  it('сбой обслуживания не пробрасывается (живое чтение не останавливается)', async () => {
    const { io } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const redis = fakeRedis({
      xautoclaim: vi.fn(async () => {
        throw new Error('connection lost');
      }),
    });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(consumer.runMaintenance()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
    // Обычный сбой — не повод пересоздавать группу.
    expect(redis.xgroup).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('NOGROUP при обслуживании: группа пересоздаётся, сбой не пробрасывается (AUD-021)', async () => {
    const { io } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const redis = fakeRedis({
      xautoclaim: vi.fn(async () => {
        throw new Error(
          "NOGROUP No such key 'nodus:domain:events' or consumer group 'g' in XAUTOCLAIM",
        );
      }),
    });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(consumer.runMaintenance()).resolves.toBeUndefined();
    expect(redis.xgroup).toHaveBeenCalledWith('CREATE', DOMAIN_EVENTS_STREAM, 'g', '$', 'MKSTREAM');
    expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toContain('lost (NOGROUP)');
    warn.mockRestore();
  });

  it('сбой memberIds: запись НЕ ACK; после восстановления доставлена в user-комнаты (#810)', async () => {
    const { io, calls } = fakeIo();
    const memberIds = vi
      .fn()
      .mockRejectedValueOnce(new Error('connection pool exhausted'))
      .mockResolvedValue([USER_A]);
    const store: MembershipStore = { isMember: vi.fn(), memberIds, userRef: vi.fn() };
    const raw = JSON.stringify(envelope('chat.message_sent', { conversationId: CONV }));
    const redis = fakeRedis({
      xautoclaim: vi
        .fn()
        .mockResolvedValueOnce(['0-0', [['1-0', ['envelope', raw]]], []])
        .mockResolvedValueOnce(['0-0', [['1-0', ['envelope', raw]]], []]),
    });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // Первый проход: смотревшие в беседу (conv-комната) получили, участники
    // вне неё — нет; запись осталась в PEL и ждёт восстановления БД.
    await consumer.runMaintenance();
    expect(redis.xack).not.toHaveBeenCalled();
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`]);
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'delivery deferred (infrastructure)',
    );

    // Второй проход (XAUTOCLAIM после восстановления): попап/инвалидация
    // доезжают в user-комнаты, запись ACK-нута — потерь нет.
    await consumer.runMaintenance();
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `conv:${CONV}`, `user:${USER_A}`]);
    expect(redis.xack).toHaveBeenCalledWith(DOMAIN_EVENTS_STREAM, 'g', '1-0');
    warn.mockRestore();
  });

  it('poison-запись: битый JSON/schema/скалярный payload — warn и XACK, группу не блокирует (#810)', async () => {
    const { io } = fakeIo();
    const memberIds = vi.fn();
    const store: MembershipStore = { isMember: vi.fn(), memberIds, userRef: vi.fn() };
    const redis = fakeRedis({
      xautoclaim: vi.fn(async () => [
        '0-0',
        [
          ['2-0', ['envelope', '{oops']],
          ['3-0', ['envelope', '{"type":"","payload":{},"seq":1,"ts":"x"}']],
          // Схема пропускает `payload: unknown`, но маршрутизация читает поля
          // объекта — детерминированный TypeError, ретрай не поможет.
          [
            '4-0',
            [
              'envelope',
              '{"type":"chat.message_sent","payload":"x","seq":1,"ts":"2026-11-13T00:00:00.000Z"}',
            ],
          ],
        ],
        [],
      ]),
    });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await consumer.runMaintenance();

    expect(redis.xack).toHaveBeenCalledTimes(3);
    expect(redis.xack).toHaveBeenNthCalledWith(1, DOMAIN_EVENTS_STREAM, 'g', '2-0');
    expect(redis.xack).toHaveBeenNthCalledWith(2, DOMAIN_EVENTS_STREAM, 'g', '3-0');
    expect(redis.xack).toHaveBeenNthCalledWith(3, DOMAIN_EVENTS_STREAM, 'g', '4-0');
    expect(memberIds).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'poison stream entry skipped',
    );
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain('reason=payload');
    warn.mockRestore();
  });
});

describe('ChatEventsConsumer: восстановление после NOGROUP (AUD-021)', () => {
  const raw = JSON.stringify(envelope('chat.message_sent', { conversationId: CONV }));

  it('цикл чтения: NOGROUP → группа пересоздаётся, доставка продолжается', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn(),
      memberIds: vi.fn(async () => [USER_A]),
      userRef: vi.fn(),
    };
    const redis = fakeRedis({
      xreadgroup: vi
        .fn()
        .mockRejectedValueOnce(
          new Error("NOGROUP No such key 'nodus:domain:events' or consumer group 'g'"),
        )
        .mockResolvedValueOnce([[DOMAIN_EVENTS_STREAM, [['1-0', ['envelope', raw]]]]]),
    });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(consumer.pollOnce()).resolves.toBe(false);
    expect(redis.xgroup).toHaveBeenCalledWith('CREATE', DOMAIN_EVENTS_STREAM, 'g', '$', 'MKSTREAM');

    // Следующий цикл — без перезапуска: запись доставлена и ACK-нута.
    await expect(consumer.pollOnce()).resolves.toBe(true);
    expect(calls.map((call) => call.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`]);
    expect(redis.xack).toHaveBeenCalledWith(DOMAIN_EVENTS_STREAM, 'g', '1-0');
    warn.mockRestore();
  });

  it('/health: сбой чтения дольше порога — нездоров, успешное чтение восстанавливает', async () => {
    const { io } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const xreadgroup = vi.fn(() => new Promise(() => undefined));
    const redis = fakeRedis({ xreadgroup });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // До start() consumer считается нездоровым (W1-14).
    expect(consumer.isHealthy()).toBe(false);
    await consumer.start();
    // Даём фоновому loop() дойти до блокирующего XREADGROUP, затем управляем pollOnce() вручную.
    await vi.waitFor(() => expect(xreadgroup).toHaveBeenCalledTimes(1));
    xreadgroup.mockRejectedValueOnce(new Error('connection reset')).mockResolvedValueOnce(null);
    const t0 = Date.now();

    await consumer.pollOnce();
    expect(consumer.isHealthy(t0)).toBe(true); // деградация не мгновенная
    expect(consumer.isHealthy(t0 + 31_000)).toBe(false); // дольше порога 30 с

    await consumer.pollOnce(); // чтение восстановилось
    expect(consumer.isHealthy(t0 + 31_000)).toBe(true);
    await consumer.stop();
    errorSpy.mockRestore();
  });

  it('/health: нет соединения с Redis — нездоров сразу', () => {
    const { io } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const redis = fakeRedis({ status: 'reconnecting' });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });

    expect(consumer.isHealthy()).toBe(false);
  });

  it('батчует XACK в один вызов на пачку и отбрасывает poison после 5 сбоев (#1431)', async () => {
    const { io } = fakeIo();
    const memberIds = vi.fn(async () => [USER_A]);
    const store: MembershipStore = { isMember: vi.fn(), memberIds, userRef: vi.fn() };
    const raw = JSON.stringify(envelope('chat.message_sent', { conversationId: CONV }));
    const redis = fakeRedis({
      xreadgroup: vi.fn(async () => [
        [
          DOMAIN_EVENTS_STREAM,
          [
            ['1-0', ['envelope', raw]],
            ['2-0', ['envelope', raw]],
          ],
        ],
      ]),
    });
    const consumer = new ChatEventsConsumer(redis as unknown as Redis, io, store, { group: 'g' });
    await consumer.pollOnce();
    expect(redis.xack).toHaveBeenCalledTimes(1);
    expect(redis.xack).toHaveBeenCalledWith(DOMAIN_EVENTS_STREAM, 'g', '1-0', '2-0');

    // Постоянно падающая запись не должна крутиться вечно: на 5-й попытке ACK-ается.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    memberIds.mockRejectedValue(new Error('invalid input syntax for type uuid'));
    const failRedis = fakeRedis({
      xreadgroup: vi.fn(async () => [[DOMAIN_EVENTS_STREAM, [['9-0', ['envelope', raw]]]]]),
    });
    const failConsumer = new ChatEventsConsumer(failRedis as unknown as Redis, io, store, {
      group: 'g',
    });
    for (let i = 0; i < 4; i++) {
      await failConsumer.pollOnce();
      expect(failRedis.xack).not.toHaveBeenCalled();
    }
    await failConsumer.pollOnce();
    expect(failRedis.xack).toHaveBeenCalledWith(DOMAIN_EVENTS_STREAM, 'g', '9-0');
    warn.mockRestore();
  });
});
