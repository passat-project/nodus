import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import { CRM_EVENTS, PORTAL_SETTINGS_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { PRESENCE_ROOM } from './rooms.ts';
import { routeEnvelope } from './route-envelope.ts';

/** Создаёт мок Socket.IO сервера для перехвата широковещательных событий. */
function makeIo() {
  const emitted: { room: string | string[]; event: string; data: unknown }[] = [];
  const io = {
    to: vi.fn((room: string | string[]) => ({
      emit: vi.fn((event: string, data: unknown) => {
        emitted.push({ room, event, data });
      }),
    })),
  } as unknown as Server;
  return { io, emitted };
}

/** Собирает тестовый envelope с фиксированным actorId для проверки обезличивания. */
function makeEnvelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return {
    seq: 1,
    ts: '2026-12-22T10:00:00Z',
    type,
    actorId: '00000000-0000-4000-8000-000000000001',
    payload,
  };
}

describe('routeEnvelope — crm.* и settings.file_servers_updated (W14-15, W14-18)', () => {
  const store = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() } as MembershipStore;
  const counterpartyId = '00000000-0000-4000-8000-0000000000c1';

  it('все 6 событий CRM_EVENTS уходят в PRESENCE_ROOM строго с { counterpartyId } без shortName, unp и actorId', async () => {
    const { io, emitted } = makeIo();

    for (const eventType of Object.values(CRM_EVENTS)) {
      await routeEnvelope(
        io,
        store,
        makeEnvelope(eventType, {
          counterpartyId,
          shortName: 'ООО Тест',
          unp: '190000001',
          contactId: '00000000-0000-4000-8000-0000000000c2',
          fields: ['shortName'],
        }),
      );
    }

    expect(emitted).toHaveLength(6);
    for (const [index, eventType] of Object.values(CRM_EVENTS).entries()) {
      const entry = emitted[index]!;
      expect(entry.room).toBe(PRESENCE_ROOM);
      expect(entry.event).toBe(eventType);
      const sent = entry.data as Partial<RealtimeEnvelope>;
      expect(sent.actorId).toBeUndefined();
      expect(sent.payload).toEqual({ counterpartyId });
    }
  });

  it('CRM_EVENTS без строкового counterpartyId игнорируется и не уходит в сокеты', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(CRM_EVENTS.COUNTERPARTY_CREATED, { shortName: 'ООО Без ИД', unp: '100' }),
    );
    expect(emitted).toHaveLength(0);
  });

  it('PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED уходит в PRESENCE_ROOM с { count } без actorId', async () => {
    const { io, emitted } = makeIo();
    await routeEnvelope(
      io,
      store,
      makeEnvelope(PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED, {
        count: 3,
        servers: ['\\\\FS01\\Share'],
      }),
    );

    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.room).toBe(PRESENCE_ROOM);
    expect(emitted[0]!.event).toBe(PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED);
    const sent = emitted[0]!.data as Partial<RealtimeEnvelope>;
    expect(sent.actorId).toBeUndefined();
    expect(sent.payload).toEqual({ count: 3 });
  });
});
