/* eslint-disable nodus-internal/max-lines-warn -- сценарии маршрутизации одним набором (#1097): общие фикстуры envelope/fakeIo и сверка «событие → комната» рядом */
import { describe, expect, it, vi } from 'vitest';
import type { Server } from 'socket.io';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { routeEnvelope } from './route-envelope.js';
import type { MembershipStore } from './membership.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const USER_A = '00000000-0000-4000-8000-0000000000a1';
const USER_B = '00000000-0000-4000-8000-0000000000a2';

/** io.to(room).emit(type, envelope) → список [room, type, except?]. */
function fakeIo() {
  const calls: { room: string; type: string; envelope: RealtimeEnvelope; except?: string }[] = [];
  const io = {
    to(target: string | string[]) {
      const rooms = Array.isArray(target) ? target : [target];
      return {
        emit(type: string, envelope: RealtimeEnvelope) {
          for (const room of rooms) calls.push({ room, type, envelope });
        },
        except(excluded: string) {
          return {
            emit(type: string, envelope: RealtimeEnvelope) {
              for (const room of rooms) calls.push({ room, type, envelope, except: excluded });
            },
          };
        },
      };
    },
  } as unknown as Server;
  return { io, calls };
}

function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-09-25T00:00:00.000Z' };
}

describe('routeEnvelope', () => {
  it('каталожные события типов задач (#378): всем аутентифицированным (presence)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('workflow.type_created', { typeId: USER_A, name: 'Тест' }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('workflow.published', { workflowId: USER_B, version: 2 }),
    );
    await routeEnvelope(io, store, envelope('workflow.layout_changed', { workflowId: USER_B }));
    expect(calls.map((c) => c.room)).toEqual(['presence', 'presence', 'presence']);
  });

  it('каталог атрибутов и справочников (#431): всем аутентифицированным (presence)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('custom_field.definition_changed', {
        definitionId: USER_A,
        scope: 'task',
        change: 'created',
      }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('dictionary.item_deleted', { dictionaryId: USER_B, itemId: USER_A }),
    );
    expect(calls.map((c) => c.room)).toEqual(['presence', 'presence']);
  });

  it('отсутствия (#1097): всем аутентифицированным (presence), без адресатов', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    for (const type of ['absence.created', 'absence.updated', 'absence.deleted']) {
      await routeEnvelope(io, store, envelope(type, { absenceId: USER_B, userId: USER_A }));
    }
    expect(calls.map((c) => [c.room, c.type])).toEqual([
      ['presence', 'absence.created'],
      ['presence', 'absence.updated'],
      ['presence', 'absence.deleted'],
    ]);
    // Гидратация участников не нужна: событие не про беседу.
    expect(store.memberIds).not.toHaveBeenCalled();
  });

  it('каталог видов папок (#556): всем аутентифицированным (presence)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('project.node_kind_changed', {
        kindId: USER_A,
        change: 'updated',
        fields: ['form'],
      }),
    );
    expect(calls.map((c) => c.room)).toEqual(['presence']);
    expect(calls[0]?.type).toBe('project.node_kind_changed');
  });

  it('обновление Главной (#1201): всем аутентифицированным (presence) строго для scope=home', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('home.dashboard_updated', { scope: 'home', scopeId: 'default', revision: 2 }),
    );
    // Не-home scope (например, секретный проект в будущем) не должен уходить в общий presence.
    await routeEnvelope(
      io,
      store,
      envelope('home.dashboard_updated', { scope: 'project', scopeId: 'secret-id', revision: 1 }),
    );
    expect(calls.map((c) => [c.room, c.type])).toEqual([['presence', 'home.dashboard_updated']]);
    expect(store.memberIds).not.toHaveBeenCalled();
  });

  it('message_sent: комната беседы + user-комнаты участников (список бесед)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn(),
      memberIds: vi.fn(async () => [USER_A, USER_B]),
      userRef: vi.fn(),
    };
    await routeEnvelope(io, store, envelope('chat.message_sent', { conversationId: CONV, seq: 5 }));
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`, `user:${USER_B}`]);
  });

  it('reaction_added: только комната беседы (список бесед не меняется)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn(),
      memberIds: vi.fn(async () => [USER_A]),
      userRef: vi.fn(),
    };
    await routeEnvelope(io, store, envelope('chat.reaction_added', { conversationId: CONV }));
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`]);
  });

  it('poll_edited: комната беседы + user-комнаты участников (превью списка)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn(),
      memberIds: vi.fn(async () => [USER_A]),
      userRef: vi.fn(),
    };
    await routeEnvelope(io, store, envelope('chat.poll_edited', { conversationId: CONV }));
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`]);
  });

  it('backlinks_changed (#1395): комната беседы + user-комнаты только участников беседы (без presence)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn(),
      memberIds: vi.fn(async () => [USER_A, USER_B]),
      userRef: vi.fn(),
    };
    await routeEnvelope(
      io,
      store,
      envelope('chat.backlinks_changed', {
        conversationId: CONV,
        targets: [{ entityKind: 'task', entityId: '00000000-0000-4000-8000-0000000000t1' }],
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`, `user:${USER_B}`]);
    expect(calls.every((c) => c.room !== 'presence')).toBe(true);
  });

  it('conversation_created: user-комнаты первичных участников', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.conversation_created', { memberIds: [USER_A, USER_B] }),
    );
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_A}`, `user:${USER_B}`]);
  });

  it('member_added: комната беседы + user-комнаты добавленных', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.member_added', { conversationId: CONV, userIds: [USER_B] }),
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_B}`]);
  });

  it('conversation_updated (#186): комната беседы + user-комнаты участников (название/аватар в списке)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = {
      isMember: vi.fn(),
      memberIds: vi.fn(async () => [USER_A, USER_B]),
      userRef: vi.fn(),
    };
    await routeEnvelope(
      io,
      store,
      envelope('chat.conversation_updated', { conversationId: CONV, title: 'Новое' }),
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_A}`, `user:${USER_B}`]);
  });

  it('member_removed (#186/#252): комнаты + сокеты исключённого выходят из беседы', async () => {
    const { io, calls } = fakeIo();
    const socket = {
      data: { convRooms: new Set([`conv:${CONV}`, 'conv:other']) },
      leave: vi.fn(),
    };
    const inRoom = vi.fn(() => ({ fetchSockets: async () => [socket] }));
    (io as unknown as { in: typeof inRoom }).in = inRoom;
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.member_removed', { conversationId: CONV, userId: USER_B, actorId: USER_A }),
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_B}`]);
    expect(inRoom).toHaveBeenCalledWith(`user:${USER_B}`);
    expect(socket.leave).toHaveBeenCalledWith(`conv:${CONV}`);
    expect([...socket.data.convRooms]).toEqual(['conv:other']);
  });

  it('member_role_changed (#186): комната беседы + user-комната целевого', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.member_role_changed', {
        conversationId: CONV,
        userId: USER_B,
        role: 'admin',
        actorId: USER_A,
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`conv:${CONV}`, `user:${USER_B}`]);
  });

  it('notification.dispatch_requested: user-комната получателя (snapshot.userId)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('notification.dispatch_requested', {
        snapshot: { notificationId: 'n1', userId: USER_B, priority: 'high' },
        attempt: 0,
        seq: 9,
      }),
    );
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_B}`]);
    expect(calls[0]!.type).toBe('notification.dispatch_requested');
  });

  it('notification.dispatch_batch (#1281): разворачивает компактный формат shared+recipients в dispatch_requested', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('notification.dispatch_batch', {
        shared: {
          sourceId: CONV,
          conversationId: CONV,
          conversationTitle: 'Общий',
          messageId: 'm-1',
          threadRootId: null,
          preview: 'Привет всем',
          actorName: 'Иван',
          audience: [USER_A, USER_B],
        },
        recipients: [
          { notificationId: 'n1', userId: USER_A, priority: 'high', kind: 'chat.mention', seq: 10 },
          [],
          {
            notificationId: 'n2',
            userId: USER_B,
            priority: 'low',
            kind: 'chat.group_message',
            seq: 11,
            silent: true,
          },
        ],
      }),
    );
    expect(calls.map((c) => [c.room, c.type])).toEqual([
      [`user:${USER_A}`, 'notification.dispatch_requested'],
      [`user:${USER_B}`, 'notification.dispatch_requested'],
    ]);
    expect(calls[0]!.envelope.payload).toEqual({
      snapshot: {
        sourceId: CONV,
        conversationId: CONV,
        conversationTitle: 'Общий',
        messageId: 'm-1',
        threadRootId: null,
        preview: 'Привет всем',
        actorName: 'Иван',
        notificationId: 'n1',
        userId: USER_A,
        priority: 'high',
        kind: 'chat.mention',
        silent: false,
      },
      attempt: 0,
      seq: 10,
    });
    expect(
      (calls[0]!.envelope.payload as { snapshot: Record<string, unknown> }).snapshot,
    ).not.toHaveProperty('audience');
    expect(
      (calls[1]!.envelope.payload as { snapshot: Record<string, unknown> }).snapshot.silent,
    ).toBe(true);
  });

  it('notification.dispatch_batch (#1281): компактный формат обрезает > 200 получателей с предупреждением', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const recipients = Array.from({ length: 205 }, (_, i) => ({
      notificationId: `n-${i}`,
      userId: USER_A,
      priority: 'low',
      kind: 'chat.group_message',
      seq: i + 1,
    }));
    try {
      await routeEnvelope(
        io,
        store,
        envelope('notification.dispatch_batch', { shared: { sourceId: CONV }, recipients }),
      );
      expect(calls).toHaveLength(200);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('notification.dispatch_batch (#1278): разворачивает пакет в dispatch_requested по user-комнатам без утечки соседей', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('notification.dispatch_batch', {
        items: [
          {
            snapshot: { notificationId: 'n1', userId: USER_A, priority: 'high' },
            attempt: 0,
            seq: 10,
          },
          { invalid: true },
          {
            snapshot: { notificationId: 'n2', userId: USER_B, priority: 'low' },
            attempt: 0,
            seq: 11,
          },
        ],
      }),
    );
    expect(calls.map((c) => [c.room, c.type])).toEqual([
      [`user:${USER_A}`, 'notification.dispatch_requested'],
      [`user:${USER_B}`, 'notification.dispatch_requested'],
    ]);
    // Каждый получатель видит только свой snapshot, не массив соседних получателей.
    expect(calls[0]!.envelope.payload).toEqual({
      snapshot: { notificationId: 'n1', userId: USER_A, priority: 'high' },
      attempt: 0,
      seq: 10,
    });
    expect(calls[1]!.envelope.payload).toEqual({
      snapshot: { notificationId: 'n2', userId: USER_B, priority: 'low' },
      attempt: 0,
      seq: 11,
    });
  });

  it('notification.dispatch_batch (#1278): ограничивает обход 200 элементами и отбрасывает массивы', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const items = [
      [],
      { snapshot: [], attempt: 0, seq: 1 },
      ...Array.from({ length: 205 }, (_, i) => ({
        snapshot: { notificationId: `n-${i}`, userId: USER_A, priority: 'low' },
        attempt: 0,
        seq: i + 10,
      })),
    ];
    try {
      await routeEnvelope(io, store, envelope('notification.dispatch_batch', { items }));
      // Первые 2 элемента из 200 невалидны (массивы) → доставлены строго оставшиеся 198, лишние >200 обрезаны.
      expect(calls).toHaveLength(198);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('notification.read/acked: user-комната из payload.userId', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(io, store, envelope('notification.read', { userId: USER_A }));
    await routeEnvelope(
      io,
      store,
      envelope('notification.acked', { userId: USER_B, messageId: 'm1' }),
    );
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_A}`, `user:${USER_B}`]);
  });

  it('task.* (#37): user-комнаты аудитории задачи', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('task.stage_changed', { taskId: 't1', number: 1, audience: [USER_A, USER_B] }),
    );
    await routeEnvelope(io, store, envelope('task.updated', { taskId: 't1' }));
    expect(calls.map((c) => c.room)).toEqual([`user:${USER_A}`, `user:${USER_B}`]);
    // Список адресатов — для gateway, клиенту не уходит (#328); данные события целы.
    for (const call of calls) {
      expect(call.envelope.payload).not.toHaveProperty('audience');
      expect(call.envelope.payload).toMatchObject({ taskId: 't1', number: 1 });
    }
  });

  it('доменные составы событий беседы (memberIds/userIds) клиенту остаются (#328)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('chat.member_added', { conversationId: CONV, userIds: [USER_B], role: 'member' }),
    );
    for (const call of calls) expect(call.envelope.payload).toMatchObject({ userIds: [USER_B] });
  });

  it('служебные поля roleActionUserIds и awaitingUserIds не утекают в WS-пакет клиентам (#1416)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('task.stage_changed', {
        taskId: 't1',
        audience: [USER_A],
        roleActionUserIds: [USER_B],
      }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('project.stage_changed', {
        projectId: 'p1',
        audience: [USER_A],
        awaitingUserIds: [USER_B],
      }),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]!.envelope.payload).not.toHaveProperty('roleActionUserIds');
    expect(calls[1]!.envelope.payload).not.toHaveProperty('awaitingUserIds');
  });

  it('участники родителя, не входящие в подзадачу, получают обезличенный сигнал по id родителя (#1452)', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    const parentOwner = '00000000-0000-4000-8000-000000000099';
    await routeEnvelope(io, store, {
      ...envelope('task.stage_changed', {
        taskId: 'sub-1',
        parentId: 'parent-1',
        toStageName: 'Секретный статус',
        comment: 'Конфиденциальный комментарий',
        audience: [USER_A],
        parentAudience: [USER_A, parentOwner],
      }),
      actorId: USER_A,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ room: `user:${USER_A}`, type: 'task.stage_changed' });
    expect(calls[0]!.envelope.payload).not.toHaveProperty('parentAudience');
    expect(calls[1]).toMatchObject({ room: `user:${parentOwner}`, type: 'task.updated' });
    expect(calls[1]!.envelope.payload).toEqual({ taskId: 'parent-1', fields: ['subtasks'] });
    expect(calls[1]!.envelope.actorId).toBeUndefined();
  });

  it('отсутствия (#1485): settings_updated → presence, counters_changed → строго user-комнаты без audience, rejected не уходит', async () => {
    const { io, calls } = fakeIo();
    const store: MembershipStore = { isMember: vi.fn(), memberIds: vi.fn(), userRef: vi.fn() };
    await routeEnvelope(
      io,
      store,
      envelope('absence.settings_updated', { updatedAt: '2026-12-15T08:00:00.000Z' }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('absence.counters_changed', { audience: [USER_A, USER_B], reason: 'reminder' }),
    );
    await routeEnvelope(
      io,
      store,
      envelope('absence.rejected', {
        absenceId: '00000000-0000-4000-8000-0000000000d1',
        userId: USER_A,
        type: 'vacation',
        startDate: '2026-12-20',
        endDate: '2026-12-25',
        decisionComment: 'Личная причина отказа',
      }),
    );
    expect(calls.map((c) => [c.room, c.type])).toEqual([
      ['presence', 'absence.settings_updated'],
      [`user:${USER_A}`, 'absence.counters_changed'],
      [`user:${USER_B}`, 'absence.counters_changed'],
    ]);
    expect(calls[1]!.envelope.payload).toEqual({ reason: 'reminder' });
    expect(calls[1]!.envelope.payload).not.toHaveProperty('audience');
    expect(calls.every((c) => c.type !== 'absence.rejected')).toBe(true);
    expect(store.memberIds).not.toHaveBeenCalled();
  });
});
