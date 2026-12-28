import type { Server } from 'socket.io';
import { TASK_EVENTS, type RealtimeEnvelope } from '@nodus/contracts';

import { userRoom } from './rooms.ts';

/**
 * Доставляет `task.*` событие основной аудитории (участники + решающие), а для
 * участников родительской задачи, не входящих в подзадачу (#1452), отправляет
 * обезличенный сигнал по id родителя без раскрытия данных подзадачи.
 */
export function routeTaskEvent(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
  emitToUsers: (io: Server, envelope: RealtimeEnvelope, userIds: string[]) => void,
  memberIdsOf: (value: unknown) => string[],
): void {
  const deciderIds = Array.isArray(payload.deciderIds)
    ? payload.deciderIds.filter((id): id is string => typeof id === 'string')
    : [];
  const primaryRecipients = new Set([...memberIdsOf(payload.audience), ...deciderIds]);
  // В WS-доставке `task.*` вырезаем `nodeId` и `previousNodeId` (#1794),
  // а для `task.relation_changed` — метаданные связанной задачи (`relatedTaskId`,
  // `relatedTaskNumber`, `action`, `kind`, #1965), чтобы не раскрывать скрытую/секретную
  // вторую сторону участникам открытой карточки (клиент читает только `taskId`).
  let primaryEnvelope = envelope;
  const isRelationChanged = envelope.type === TASK_EVENTS.RELATION_CHANGED;
  const isHiddenTimerStopped =
    envelope.type === TASK_EVENTS.TIMER_STOPPED &&
    envelope.payload &&
    typeof envelope.payload === 'object' &&
    (envelope.payload as Record<string, unknown>).hidden === true;
  if (
    envelope.payload &&
    typeof envelope.payload === 'object' &&
    ('nodeId' in envelope.payload ||
      'previousNodeId' in envelope.payload ||
      isRelationChanged ||
      isHiddenTimerStopped)
  ) {
    const clean = { ...(envelope.payload as Record<string, unknown>) };
    delete clean.nodeId;
    delete clean.previousNodeId;
    if (isRelationChanged) {
      delete clean.relatedTaskId;
      delete clean.relatedTaskNumber;
      delete clean.action;
      delete clean.kind;
      delete clean.direction;
    }
    if (isHiddenTimerStopped) {
      delete clean.taskId;
      delete clean.number;
      // Явно собираем пакет без верхнеуровневого `actorId`, чтобы не раскрывать UUID инициатора.
      primaryEnvelope = {
        type: envelope.type,
        payload: clean,
        seq: envelope.seq,
        ts: envelope.ts,
      };
    } else {
      primaryEnvelope = { ...envelope, payload: clean };
    }
  }
  emitToUsers(io, primaryEnvelope, [...primaryRecipients]);

  const emitParentSignal = (parentId: unknown, rawParentAudience: unknown) => {
    if (typeof parentId !== 'string') return;
    const parentOnly = memberIdsOf(rawParentAudience).filter((id) => !primaryRecipients.has(id));
    if (parentOnly.length === 0) return;
    // Формируем обезличенный пакет явно без `actorId`, чтобы участник родителя
    // не видел UUID инициатора изменений в недоступной ему подзадаче (#1452).
    const parentSignal: RealtimeEnvelope = {
      type: TASK_EVENTS.UPDATED,
      payload: { taskId: parentId, fields: ['subtasks'] },
      seq: envelope.seq,
      ts: envelope.ts,
    };
    emitToUsers(io, parentSignal, parentOnly);
  };
  emitParentSignal(payload.parentId, payload.parentAudience);
  emitParentSignal(payload.previousParentId, payload.previousParentAudience);
}

/**
 * Вырезает служебные поля адресации (`audience`, `parentAudience`,
 * `previousParentAudience`, `deciderIds`, `participantIds`, `realtimeBroadcast`,
 * `roleActionUserIds`, `awaitingUserIds`, `notifyAuthorId`), чтобы они не утекали в WS клиентам.
 */
export function stripServiceAudience(
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
): RealtimeEnvelope {
  if (
    !('audience' in payload) &&
    !('parentAudience' in payload) &&
    !('previousParentAudience' in payload) &&
    !('deciderIds' in payload) &&
    !('participantIds' in payload) &&
    !('realtimeBroadcast' in payload) &&
    !('roleActionUserIds' in payload) &&
    !('awaitingUserIds' in payload) &&
    !('notifyAuthorId' in payload)
  ) {
    return envelope;
  }
  const visible = { ...payload };
  delete visible.audience;
  delete visible.parentAudience;
  delete visible.previousParentAudience;
  delete visible.deciderIds;
  delete visible.participantIds;
  delete visible.realtimeBroadcast;
  delete visible.roleActionUserIds;
  delete visible.awaitingUserIds;
  delete visible.notifyAuthorId;
  return { ...envelope, payload: visible };
}

/** Утилита отправки пакета в user-комнаты уникального списка получателей. */
export function emitToUserRooms(io: Server, envelope: RealtimeEnvelope, userIds: string[]): void {
  const rooms = [...new Set(userIds)].map(userRoom);
  if (rooms.length === 0) return;
  io.to(rooms.length === 1 ? rooms[0]! : rooms).emit(envelope.type, envelope);
}
