import { describe, expect, it, vi } from 'vitest';

import {
  chatConversationUrl,
  chatMessageUrl,
  messengerTabForType,
  messengerTabSearch,
  notifyMessengerTargetOpen,
  resolveChatTab,
  stageMessengerConversation,
  stageMessengerNavigation,
  stageMessengerProjectFolder,
  stageMessengerThread,
  subscribeMessengerConversation,
  subscribeMessengerNavigation,
  subscribeMessengerProjectFolder,
  subscribeMessengerTargetOpen,
  subscribeMessengerThread,
  takeMessengerConversation,
  takeMessengerNavigation,
  takeMessengerProjectFolder,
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

  it('вкладка внешнего открытия: задачи/письма/проекты → projects, остальное → chats (#456, #1510)', () => {
    expect(messengerTabForType('task')).toBe('projects');
    expect(messengerTabForType('letter')).toBe('projects');
    expect(messengerTabForType('project_chat')).toBe('projects');
    expect(messengerTabForType('project_node')).toBe('projects');
    expect(messengerTabForType('project_channel', true)).toBe('projects');
    expect(messengerTabForType('direct')).toBe('chats');
    expect(messengerTabForType('group')).toBe('chats');
    expect(messengerTabForType('project_channel')).toBe('chats');
  });

  it('адрес беседы несёт вкладку потока и тред (#1062, #1510)', () => {
    expect(chatConversationUrl(CONV, { type: 'task' })).toBe(`/chat/${CONV}?tab=projects`);
    expect(chatConversationUrl(CONV, { type: 'letter', threadRootId: THREAD })).toBe(
      `/chat/${CONV}?tab=projects&thread=${THREAD}`,
    );
    expect(chatConversationUrl(CONV, { type: 'direct' })).toBe(`/chat/${CONV}`);
    expect(chatConversationUrl(CONV, { type: 'group', threadRootId: THREAD })).toBe(
      `/chat/${CONV}?thread=${THREAD}`,
    );
  });

  it('адрес сообщения (#863, #1510): беседа + вкладка + тред + message', () => {
    const MSG = '00000000-0000-4000-8000-0000000000a1';
    expect(chatMessageUrl(CONV, MSG)).toBe(`/chat/${CONV}?message=${MSG}`);
    expect(chatMessageUrl(CONV, MSG, { type: 'task' })).toBe(
      `/chat/${CONV}?tab=projects&message=${MSG}`,
    );
    expect(chatMessageUrl(CONV, MSG, { type: 'group', threadRootId: THREAD })).toBe(
      `/chat/${CONV}?thread=${THREAD}&message=${MSG}`,
    );
  });

  it('search вкладки: задачи/письма/проекты → tab=projects, остальные → без параметра (#1062, #1510)', () => {
    expect(messengerTabSearch('task')).toEqual({ tab: 'projects' });
    expect(messengerTabSearch('letter')).toEqual({ tab: 'projects' });
    expect(messengerTabSearch('project_chat')).toEqual({ tab: 'projects' });
    expect(messengerTabSearch('direct')).toEqual({});
    expect(messengerTabSearch(undefined)).toEqual({});
  });

  it('resolveChatTab: явный ?tab= главнее, устаревшие tasks/letters → projects (#1062, #1510)', () => {
    expect(resolveChatTab('tasks', 'direct')).toBe('projects');
    expect(resolveChatTab('projects', 'direct')).toBe('projects');
    expect(resolveChatTab('letters', 'direct')).toBe('projects');
    expect(resolveChatTab('settings', 'task')).toBe('settings');
    expect(resolveChatTab('chats', 'task')).toBe('chats');
    expect(resolveChatTab(undefined, 'task')).toBe('projects');
    expect(resolveChatTab(undefined, 'letter')).toBe('projects');
    expect(resolveChatTab(undefined, 'direct')).toBe('chats');
    expect(resolveChatTab(undefined, undefined)).toBe('chats');
  });

  it('notifyMessengerTargetOpen / subscribeMessengerTargetOpen изолированы по tabId (#2052)', () => {
    const tab1Events: Array<{ conversationId: string; threadRootId: string | null }> = [];
    const tab2Events: Array<{ conversationId: string; threadRootId: string | null }> = [];
    const unsub1 = subscribeMessengerTargetOpen((t) => tab1Events.push(t), 'tab-1');
    const unsub2 = subscribeMessengerTargetOpen((t) => tab2Events.push(t), 'tab-2');

    notifyMessengerTargetOpen('c-task-1', null, 'tab-1');
    expect(tab1Events).toEqual([{ conversationId: 'c-task-1', threadRootId: null }]);
    expect(tab2Events).toEqual([]);

    unsub1();
    notifyMessengerTargetOpen('c-task-2', 'root-1', 'tab-1');
    expect(tab1Events).toHaveLength(1);
    unsub2();
  });

  it('повторные подписки/отписки subscribeMessengerTargetOpen снимают onTabDispose без утечек (#2052)', async () => {
    const { disposeTabResources } = await import('../lib/tab-dirty-registry.js');
    for (let i = 0; i < 20; i += 1) {
      const unsub = subscribeMessengerTargetOpen(() => {}, 'tab-leak-check');
      unsub();
    }
    // Повторная подписка после серии отписок работает и чисто освобождается при disposeTabResources.
    const hits: string[] = [];
    subscribeMessengerTargetOpen((t) => hits.push(t.conversationId), 'tab-leak-check');
    notifyMessengerTargetOpen('c-1', null, 'tab-leak-check');
    expect(hits).toEqual(['c-1']);

    disposeTabResources('tab-leak-check');
    notifyMessengerTargetOpen('c-2', null, 'tab-leak-check');
    expect(hits).toEqual(['c-1']);
  });

  it('stageMessengerProjectFolder / takeMessengerProjectFolder одноразовые, привязаны к projectId и изолированы по tabId (#2068)', async () => {
    const { disposeTabResources } = await import('../lib/tab-dirty-registry.js');
    const fnTab1 = vi.fn();
    const fnTab2 = vi.fn();
    const unsub1 = subscribeMessengerProjectFolder(fnTab1, 'tab-f1');
    const unsub2 = subscribeMessengerProjectFolder(fnTab2, 'tab-f2');

    expect(takeMessengerProjectFolder('p-1', 'tab-f1')).toBeNull();
    stageMessengerProjectFolder('p-1', 'n-1', {
      tabId: 'tab-f1',
      anchorConversationId: 'conv-anchor',
    });
    expect(fnTab1).toHaveBeenCalledTimes(1);
    expect(fnTab2).not.toHaveBeenCalled();
    expect(takeMessengerProjectFolder('p-other', 'tab-f1')).toBeNull();
    expect(takeMessengerProjectFolder('p-1', 'tab-f2')).toBeNull();
    expect(takeMessengerProjectFolder('p-1', 'tab-f1')).toEqual({
      projectId: 'p-1',
      nodeId: 'n-1',
      anchorConversationId: 'conv-anchor',
    });
    expect(takeMessengerProjectFolder('p-1', 'tab-f1')).toBeNull();

    unsub1();
    unsub2();
    // Повторная подписка и очистка при закрытии вкладки не оставляют мёртвых слушателей.
    const hits = vi.fn();
    subscribeMessengerProjectFolder(hits, 'tab-f-dispose');
    disposeTabResources('tab-f-dispose');
    stageMessengerProjectFolder('p-1', 'n-2', { tabId: 'tab-f-dispose' });
    expect(hits).not.toHaveBeenCalled();
    takeMessengerProjectFolder('p-1', 'tab-f-dispose');
  });
});
