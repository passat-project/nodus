import { describe, expect, it, vi } from 'vitest';

import {
  chatConversationUrl,
  chatMessageUrl,
  messengerTabForType,
  messengerTabSearch,
  resolveChatTab,
  stageMessengerConversation,
  stageMessengerNavigation,
  stageMessengerThread,
  subscribeMessengerConversation,
  subscribeMessengerNavigation,
  subscribeMessengerThread,
  takeMessengerConversation,
  takeMessengerNavigation,
  takeMessengerThread,
} from './messenger-nav.js';

/** Пристройка треда к мессенджер-карточке (#300): одноразовое потребление +
 *  подписка живой карточки (клик по уведомлению при уже открытой карточке). */

const CONV = '00000000-0000-4000-8000-0000000000c1';
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const THREAD = '00000000-0000-4000-8000-000000000071';

describe('messenger-nav', () => {
  it('потребление одноразовое и только своей беседы: undefined — нет пристойки, null — явный сброс треда (#1264)', () => {
    expect(takeMessengerThread(OTHER)).toBeUndefined();
    stageMessengerThread(CONV, THREAD);
    expect(takeMessengerThread(OTHER)).toBeUndefined();
    expect(takeMessengerThread(CONV)).toBe(THREAD);
    expect(takeMessengerThread(CONV)).toBeUndefined();

    // Явная пристойка `null` (переход к сообщению основной ленты) отличается от отсутствия (`undefined`).
    stageMessengerThread(CONV, null);
    expect(takeMessengerThread(OTHER)).toBeUndefined();
    expect(takeMessengerThread(CONV)).toBeNull();
    expect(takeMessengerThread(CONV)).toBeUndefined();
  });

  it('подписка живой карточки срабатывает на пристойку её беседы (вкл. явный сброс null)', () => {
    const seen: (string | null | undefined)[] = [];
    const unsub = subscribeMessengerThread(() => seen.push(takeMessengerThread(CONV)));
    stageMessengerThread(OTHER, THREAD); // чужая беседа — пристойки для CONV нет (undefined)
    expect(seen).toEqual([undefined]);
    stageMessengerThread(CONV, THREAD);
    expect(seen).toEqual([undefined, THREAD]); // потреблено сразу, no-op openCard не мешает
    stageMessengerThread(CONV, null);
    expect(seen).toEqual([undefined, THREAD, null]);
    unsub();
    stageMessengerThread(CONV, THREAD); // после отписки — ждёт нового потребителя
    expect(takeMessengerThread(CONV)).toBe(THREAD);
  });

  it('навигация живой карточки мессенджера: одноразовая, с подпиской и поддержкой null (#1264)', () => {
    expect(takeMessengerNavigation()).toBeNull();
    stageMessengerNavigation(CONV, THREAD);
    expect(takeMessengerNavigation()).toEqual({ conversationId: CONV, threadRootId: THREAD });
    expect(takeMessengerNavigation()).toBeNull();

    const received: unknown[] = [];
    const unsub = subscribeMessengerNavigation(() => received.push(takeMessengerNavigation()));
    stageMessengerNavigation(CONV, null);
    expect(received).toEqual([{ conversationId: CONV, threadRootId: null }]);
    unsub();
    stageMessengerNavigation(OTHER, THREAD);
    expect(received).toHaveLength(1);
    expect(takeMessengerNavigation()).toEqual({ conversationId: OTHER, threadRootId: THREAD });
  });

  it('отписка снимает слушателя', () => {
    const fn = vi.fn();
    const unsub = subscribeMessengerThread(fn);
    unsub();
    stageMessengerThread(CONV, THREAD);
    expect(fn).not.toHaveBeenCalled();
    takeMessengerThread(CONV);
  });

  it('пристойка беседы: одноразовая, только своя и с подпиской (#719)', () => {
    expect(takeMessengerConversation(OTHER)).toBe(false);
    stageMessengerConversation(CONV);
    expect(takeMessengerConversation(OTHER)).toBe(false);
    expect(takeMessengerConversation(CONV)).toBe(true);
    expect(takeMessengerConversation(CONV)).toBe(false);

    const fn = vi.fn();
    const unsub = subscribeMessengerConversation(fn);
    stageMessengerConversation(OTHER); // чужая — колбэк всё равно будит карточку
    expect(fn).toHaveBeenCalledTimes(1);
    expect(takeMessengerConversation(CONV)).toBe(false);
    expect(takeMessengerConversation(OTHER)).toBe(true);
    unsub();
    stageMessengerConversation(CONV);
    expect(fn).toHaveBeenCalledTimes(1);
    takeMessengerConversation(CONV);
  });

  it('вкладка внешнего открытия: задачи → tasks, письма → letters, проекты → projects, остальное → chats (#456)', () => {
    expect(messengerTabForType('task')).toBe('tasks');
    expect(messengerTabForType('letter')).toBe('letters');
    expect(messengerTabForType('project_chat')).toBe('projects');
    expect(messengerTabForType('project_node')).toBe('projects');
    expect(messengerTabForType('project_channel', true)).toBe('projects');
    expect(messengerTabForType('direct')).toBe('chats');
    expect(messengerTabForType('group')).toBe('chats');
    expect(messengerTabForType('project_channel')).toBe('chats');
  });

  it('адрес беседы несёт вкладку потока и тред (#1062, #456)', () => {
    expect(chatConversationUrl(CONV, { type: 'task' })).toBe(`/chat/${CONV}?tab=tasks`);
    expect(chatConversationUrl(CONV, { type: 'letter', threadRootId: THREAD })).toBe(
      `/chat/${CONV}?tab=letters&thread=${THREAD}`,
    );
    expect(chatConversationUrl(CONV, { type: 'direct' })).toBe(`/chat/${CONV}`);
    expect(chatConversationUrl(CONV, { type: 'group', threadRootId: THREAD })).toBe(
      `/chat/${CONV}?thread=${THREAD}`,
    );
  });

  it('адрес сообщения (#863): беседа + вкладка + тред + message', () => {
    const MSG = '00000000-0000-4000-8000-0000000000a1';
    expect(chatMessageUrl(CONV, MSG)).toBe(`/chat/${CONV}?message=${MSG}`);
    expect(chatMessageUrl(CONV, MSG, { type: 'task' })).toBe(
      `/chat/${CONV}?tab=tasks&message=${MSG}`,
    );
    expect(chatMessageUrl(CONV, MSG, { type: 'group', threadRootId: THREAD })).toBe(
      `/chat/${CONV}?thread=${THREAD}&message=${MSG}`,
    );
  });

  it('search вкладки: задачи → tab=tasks, письма → tab=letters, остальные → без параметра (#1062, #456)', () => {
    expect(messengerTabSearch('task')).toEqual({ tab: 'tasks' });
    expect(messengerTabSearch('letter')).toEqual({ tab: 'letters' });
    expect(messengerTabSearch('project_chat')).toEqual({ tab: 'projects' });
    expect(messengerTabSearch('direct')).toEqual({});
    expect(messengerTabSearch(undefined)).toEqual({});
  });

  it('resolveChatTab: явный ?tab= главнее, без него — тип беседы (#1062, #456)', () => {
    expect(resolveChatTab('tasks', 'direct')).toBe('tasks');
    expect(resolveChatTab('projects', 'direct')).toBe('projects');
    expect(resolveChatTab('letters', 'direct')).toBe('letters');
    expect(resolveChatTab('settings', 'task')).toBe('settings');
    expect(resolveChatTab('chats', 'task')).toBe('chats');
    expect(resolveChatTab(undefined, 'task')).toBe('tasks');
    expect(resolveChatTab(undefined, 'letter')).toBe('letters');
    expect(resolveChatTab(undefined, 'direct')).toBe('chats');
    expect(resolveChatTab(undefined, undefined)).toBe('chats');
  });
});
