import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notificationTabsEnvelopeSchema } from '../../../shared/lib/persist-zod.js';

import {
  computeFeedTabCounts,
  ensureActiveTab,
  isSystemTabId,
  isValidTabName,
  matchesCustomTab,
  resolveOrderedTabEntries,
  resolveTabs,
  type CustomFeedTab,
} from './feed-tabs.js';
import { useNotificationTabsStore } from './tabs-prefs-store.js';
import type { Notification } from '@nodus/contracts';

function notif(kind: Notification['kind'], priority: Notification['priority']): Notification {
  return {
    id: `${kind}-${priority}`,
    seq: 1,
    priority,
    kind,
    sourceType: 'conversation',
    sourceId: '11111111-1111-1111-1111-111111111111',
    actor: null,
    preview: null,
    urgentText: null,
    conversationId: null,
    conversationTitle: null,
    messageId: null,
    threadRootId: null,
    createdAt: new Date().toISOString(),
    readAt: null,
    ackAt: null,
  };
}

const TAB_POSTS: CustomFeedTab = {
  id: 't1',
  name: 'Посты каналов',
  kinds: ['chat.channel_post'],
  priorities: [],
};
const TAB_IMPORTANT: CustomFeedTab = {
  id: 't2',
  name: 'Важное',
  kinds: [],
  priorities: ['urgent', 'high'],
};

describe('feed-tabs: кастомные фильтры', () => {
  it('фильтр по kind: пост канала матчится, правка — нет', () => {
    expect(matchesCustomTab(TAB_POSTS, notif('chat.channel_post', 'low'))).toBe(true);
    expect(matchesCustomTab(TAB_POSTS, notif('chat.message_edited', 'low'))).toBe(false);
  });

  it('фильтр по priority без kind', () => {
    expect(matchesCustomTab(TAB_IMPORTANT, notif('urgent.message', 'urgent'))).toBe(true);
    expect(matchesCustomTab(TAB_IMPORTANT, notif('chat.channel_post', 'low'))).toBe(false);
  });

  it('обе оси независимы: пересечение kind И priority', () => {
    const tab: CustomFeedTab = {
      id: 't3',
      name: 'X',
      kinds: ['chat.channel_post'],
      priorities: ['high'],
    };
    expect(matchesCustomTab(tab, notif('chat.channel_post', 'high'))).toBe(true);
    expect(matchesCustomTab(tab, notif('chat.channel_post', 'low'))).toBe(false);
    expect(matchesCustomTab(tab, notif('chat.mention', 'high'))).toBe(false);
  });

  it('пустые списки = «любой» (вкладка без фильтра)', () => {
    const tab: CustomFeedTab = { id: 't4', name: 'Всё-всё', kinds: [], priorities: [] };
    expect(matchesCustomTab(tab, notif('chat.channel_post', 'low'))).toBe(true);
    expect(matchesCustomTab(tab, notif('urgent.message', 'urgent'))).toBe(true);
  });
});

describe('feed-tabs: правила защиты и резолв', () => {
  it('«Все» нельзя скрыть: скрытые системные фильтруются только кроме all (#189, #2021)', () => {
    const tabs = resolveTabs([], ['all', 'urgent']);
    expect(tabs.map((t) => t.id)).toEqual(['all', 'tasks', 'task_chats', 'mentions', 'high']);
    const highTab = tabs.find((t) => t.id === 'high')!;
    expect(highTab.match(notif('chat.mention', 'high'))).toBe(true);
    expect(highTab.match(notif('urgent.message', 'urgent'))).toBe(false);
    const tasksTab = tabs.find((t) => t.id === 'tasks')!;
    expect(tasksTab.match(notif('action.deadline', 'medium'))).toBe(true);
    expect(tasksTab.match(notif('chat.task_message', 'medium'))).toBe(false);
    const taskChatsTab = tabs.find((t) => t.id === 'task_chats')!;
    expect(taskChatsTab.match(notif('chat.task_message', 'medium'))).toBe(true);
    expect(taskChatsTab.match(notif('chat.group_message', 'medium'))).toBe(false);
  });

  it('скрытые системные исчезают; кастомные идут после системных по умолчанию', () => {
    const tabs = resolveTabs([TAB_POSTS], ['mentions', 'tasks', 'task_chats']);
    expect(tabs.map((t) => t.id)).toEqual(['all', 'urgent', 'high', 't1']);
  });

  it('resolveTabs и resolveOrderedTabEntries уважают пользовательский порядок и держат «Все» первой (#2072)', () => {
    const entries = resolveOrderedTabEntries(
      [TAB_POSTS, TAB_IMPORTANT],
      ['high'],
      ['all', 't2', 'urgent', 'unknown-id', 't2', 'tasks'],
    );
    expect(entries.map((e) => e.id)).toEqual([
      't2',
      'urgent',
      'tasks',
      'task_chats',
      'mentions',
      'high',
      't1',
    ]);
    expect(entries.find((e) => e.id === 'high')?.visible).toBe(false);

    const visible = resolveTabs(
      [TAB_POSTS, TAB_IMPORTANT],
      ['high'],
      ['all', 't2', 'urgent', 'tasks'],
    );
    expect(visible.map((t) => t.id)).toEqual([
      'all',
      't2',
      'urgent',
      'tasks',
      'task_chats',
      'mentions',
      't1',
    ]);
  });

  it('ensureActiveTab: удалённая/скрытая активная → «Все»', () => {
    const tabs = resolveTabs([TAB_POSTS], []);
    expect(ensureActiveTab('t1', tabs)).toBe('t1');
    expect(ensureActiveTab('t1', resolveTabs([], []))).toBe('all');
    expect(ensureActiveTab('mentions', resolveTabs([], ['mentions']))).toBe('all');
  });

  it('isSystemTabId / isValidTabName', () => {
    expect(isSystemTabId('all')).toBe(true);
    expect(isSystemTabId('t1')).toBe(false);
    expect(isValidTabName('  ')).toBe(false);
    expect(isValidTabName('Посты каналов')).toBe(true);
    expect(isValidTabName('а'.repeat(41))).toBe(false);
  });
});

describe('tabs-prefs-store: CRUD + persist-валидация', () => {
  beforeEach(() => {
    useNotificationTabsStore.setState({ custom: [], hiddenSystem: [], order: [] });
    vi.clearAllMocks();
  });

  it('add/update/remove кастомной вкладки и синхронизация order (#2072)', () => {
    const s = useNotificationTabsStore.getState();
    s.setOrder(['urgent', 'tasks']);
    const id = s.addTab('Посты', ['chat.channel_post'], []);
    let state = useNotificationTabsStore.getState();
    expect(state.custom).toHaveLength(1);
    expect(state.custom[0]!.id).toBe(id);
    expect(state.custom[0]!.name).toBe('Посты');
    expect(state.order).toEqual(['urgent', 'tasks', id]);
    s.updateTab(id, { name: 'Посты каналов', kinds: [], priorities: ['low'] });
    state = useNotificationTabsStore.getState();
    expect(state.custom[0]!.name).toBe('Посты каналов');
    expect(state.custom[0]!.priorities).toEqual(['low']);
    s.removeTab(id);
    expect(useNotificationTabsStore.getState().custom).toHaveLength(0);
    expect(useNotificationTabsStore.getState().order).toEqual(['urgent', 'tasks']);
  });

  it('setOrder отсекает «all» и дубли, resetTabLayout сбрасывает скрытые и порядок', () => {
    const s = useNotificationTabsStore.getState();
    const id = s.addTab('Письма', ['letter.arrived'], []);
    s.hideSystemTab('all');
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual([]);
    s.hideSystemTab('mentions');
    s.setOrder(['all', id, 'urgent', id, '']);
    expect(useNotificationTabsStore.getState().order).toEqual([id, 'urgent']);
    s.resetTabLayout();
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual([]);
    expect(useNotificationTabsStore.getState().order).toEqual([]);
    expect(useNotificationTabsStore.getState().custom).toHaveLength(1);
  });

  it('hide/show системной; повторное скрытие — no-op', () => {
    const s = useNotificationTabsStore.getState();
    s.hideSystemTab('mentions');
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual(['mentions']);
    s.hideSystemTab('mentions');
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual(['mentions']);
    s.showSystemTab('mentions');
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual([]);
  });

  it('envelope: сломанное состояние отбрасывается целиком, валидное читается', () => {
    expect(notificationTabsEnvelopeSchema.safeParse({ custom: 'мусор' }).success).toBe(true); // catch([]) — дефолт
    expect(notificationTabsEnvelopeSchema.parse({}).custom).toEqual([]);
    const parsed = notificationTabsEnvelopeSchema.safeParse({
      custom: [{ id: 't1', name: 'П', kinds: ['chat.mention'], priorities: ['high'] }],
      hiddenSystem: ['urgent'],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.custom[0]!.kinds).toEqual(['chat.mention']);
      expect(parsed.data.hiddenSystem).toEqual(['urgent']);
    }
  });

  it('envelope: «all» не проходит схему скрытых', () => {
    const parsed = notificationTabsEnvelopeSchema.safeParse({ custom: [], hiddenSystem: ['all'] });
    // catch([]) на hiddenSystem: невалидное значение → дефолт (Все всегда видна)
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.hiddenSystem).toEqual([]);
  });
});

describe('computeFeedTabCounts (#1967): стабильные счётчики при пагинации и в Истории', () => {
  it('в режиме «Новые» системные вкладки и кастомные по приоритетам берут точные числа из серверной сводки', () => {
    const custom = [TAB_POSTS, TAB_IMPORTANT];
    const tabs = resolveTabs(custom, []);
    const counts = computeFeedTabCounts({
      mode: 'unread',
      tabs,
      customTabs: custom,
      summary: { attention: 62, urgent: 5, high: 33, medium: 24, low: 8, mentions: 11 },
      // Загружена только 1-я страница (меньше сводки)
      unreadItems: [notif('chat.mention', 'high')],
      searching: false,
      hasMoreAttention: true,
      hasMoreBackground: false,
    });

    expect(counts.get('all')).toBe(70);
    expect(counts.get('urgent')).toBe(5);
    expect(counts.get('high')).toBe(33);
    expect(counts.get('mentions')).toBe(11);
    // Кастомная по приоритетам urgent+high — точная из сводки
    expect(counts.get('t2')).toBe(38);
    // Кастомная по kind при незагруженном attention — скрыта, чтобы не врать
    expect(counts.get('t1')).toBeUndefined();
  });

  it('в режиме «История» счётчики вкладок скрыты, чтобы не показывать ложный итог по первой странице', () => {
    const tabs = resolveTabs([], []);
    const counts = computeFeedTabCounts({
      mode: 'history',
      tabs,
      customTabs: [],
      summary: { attention: 62, urgent: 5, high: 33, medium: 24, low: 0, mentions: 10 },
      unreadItems: [notif('chat.mention', 'high')],
      searching: false,
      hasMoreAttention: false,
      hasMoreBackground: false,
    });

    for (const tab of tabs) {
      expect(counts.get(tab.id)).toBeUndefined();
    }
  });
});
