import type { Server, Socket } from 'socket.io';
import { REALTIME_EVENTS, chatTypingEmitSchema } from '@nodus/contracts';

import { convRoom, MAX_ROOMS_PER_SOCKET, socketConvRooms, userRoom } from './rooms.ts';
import type { MembershipStore } from './membership.ts';

/** Троттл на пару (пользователь, беседа): чаще ~3 с не рассылаем (спека #104, W1-13). */
const TYPING_THROTTLE_MS = 3_000;
/** Общий per-user rate-limit на `chat.typing` в скользящем окне (защита от амплификации, W1-13). */
const TYPING_USER_WINDOW_MS = 10_000;
const TYPING_USER_MAX_EVENTS = 20;

/**
 * «Печатает…» (#104, W1-13): троттлинг ведётся строго по `(userId, conversationId)`
 * (произвольный `threadRootId` НЕ входит в ключ, чтобы нельзя было обойти троттл и
 * раздуть память OOM), плюс общий per-user rate-limit и `O(1)` очистка в `forget`.
 */
export class TypingThrottler {
  private readonly lastSentAt = new Map<string, Map<string, number>>();
  private readonly userWindows = new Map<string, number[]>();
  private readonly io: Server;
  private readonly store: MembershipStore;

  constructor(io: Server, store: MembershipStore) {
    this.io = io;
    this.store = store;
  }

  /** Обработать событие сокета; true — прошло троттл и разошлось. */
  async handle(socket: Socket, payload: unknown, now: Date = new Date()): Promise<boolean> {
    const userId = socket.data.userId;
    if (typeof userId !== 'string') {
      return false;
    }
    const nowMs = now.getTime();
    if (!this.consumeUserBudget(userId, nowMs)) {
      return false;
    }
    const parsed = chatTypingEmitSchema.safeParse(payload);
    if (!parsed.success) {
      return false;
    }
    const conversationId = parsed.data.conversationId.toLowerCase();
    const room = convRoom(conversationId);
    if (!socketConvRooms(socket).has(room)) {
      return false; // только в присоединённых беседах — членство уже проверено
    }
    const threadRootId = parsed.data.threadRootId ?? null;
    let perUser = this.lastSentAt.get(userId);
    if (!perUser) {
      perUser = new Map<string, number>();
      this.lastSentAt.set(userId, perUser);
    }
    const last = perUser.get(conversationId) ?? 0;
    if (nowMs - last < TYPING_THROTTLE_MS) {
      return false;
    }
    if (!perUser.has(conversationId) && perUser.size >= MAX_ROOMS_PER_SOCKET) {
      const oldestConv = perUser.keys().next().value;
      if (oldestConv !== undefined) perUser.delete(oldestConv);
    }
    perUser.set(conversationId, nowMs);

    const event = {
      conversationId,
      userId,
      ...(threadRootId !== null ? { threadRootId } : {}),
    };
    socket.to(room).emit(REALTIME_EVENTS.TYPING, event);
    if (threadRootId !== null) {
      return true;
    }
    const members = await this.store.memberIds(conversationId).catch(() => null);
    if (members === null) return true;
    const targets = new Set(members.filter((member) => member !== userId).map(userRoom));
    if (targets.size > 0) {
      const target = this.io.to([...targets]);
      const emitter = typeof target.except === 'function' ? target.except(room) : target;
      emitter.emit(REALTIME_EVENTS.TYPING, event);
    }
    return true;
  }

  /** Чистка карты при disconnect пользователя за `O(1)` (W1-13). */
  forget(userId: string): void {
    this.lastSentAt.delete(userId);
    this.userWindows.delete(userId);
  }

  /** Проверяет общий per-user лимит `chat.typing` за окно 10 с. */
  private consumeUserBudget(userId: string, nowMs: number): boolean {
    let timestamps = this.userWindows.get(userId);
    if (!timestamps) {
      timestamps = [];
      this.userWindows.set(userId, timestamps);
    }
    while (timestamps.length > 0 && nowMs - timestamps[0]! >= TYPING_USER_WINDOW_MS) {
      timestamps.shift();
    }
    if (timestamps.length >= TYPING_USER_MAX_EVENTS) {
      return false;
    }
    timestamps.push(nowMs);
    return true;
  }
}
