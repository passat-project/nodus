import { CRM_EVENTS, PORTAL_SETTINGS_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';
import type { Server } from 'socket.io';

import { PRESENCE_ROOM } from './rooms.ts';

/** События CRM, ретранслируемые в presence строго обезличенно (`{ counterpartyId }`). */
const CRM_BROADCAST: ReadonlySet<string> = new Set(Object.values(CRM_EVENTS));

/**
 * Маршрутизирует обезличенные broadcast-события глобальных настроек (`portal-settings`)
 * и CRM (`crm.*`) в `PRESENCE_ROOM` без `actorId` и персональных данных.
 * Возвращает `true`, если событие обработано.
 */
export function routeCrmAndSettingsBroadcast(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
): boolean {
  if (envelope.type === PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED) {
    const safePayload = typeof payload.count === 'number' ? { count: payload.count } : {};
    const anon: RealtimeEnvelope = { ...envelope, payload: safePayload };
    delete (anon as Partial<RealtimeEnvelope>).actorId;
    delete (anon as Partial<RealtimeEnvelope>).originTabId;
    io.to(PRESENCE_ROOM).emit(envelope.type, anon);
    return true;
  }

  if (CRM_BROADCAST.has(envelope.type)) {
    if (typeof payload.counterpartyId === 'string') {
      const anon: RealtimeEnvelope = {
        ...envelope,
        payload: { counterpartyId: payload.counterpartyId },
      };
      delete (anon as Partial<RealtimeEnvelope>).actorId;
      delete (anon as Partial<RealtimeEnvelope>).originTabId;
      io.to(PRESENCE_ROOM).emit(envelope.type, anon);
    }
    return true;
  }

  return false;
}
