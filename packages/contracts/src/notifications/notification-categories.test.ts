import { describe, expect, it } from 'vitest';

import {
  chatMessageNotificationCategory,
  DEFAULT_NOTIFICATION_CATEGORIES,
  isNotificationCategoryBellEnabled,
  isNotificationCategoryPushEnabled,
  isNotificationCategoryTaskbarEnabled,
  isNotificationPaused,
  mergeNotificationCategories,
  notificationCategoryOf,
  notificationKindSchema,
} from './notifications.schemas.js';

describe('notification-categories (#2021, #1845)', () => {
  it('каждый NotificationKind однозначно распределён в одну из 8 категорий', () => {
    for (const kind of notificationKindSchema.options) {
      const cat = notificationCategoryOf(kind);
      expect([
        'urgent',
        'direct',
        'mentions',
        'reactions',
        'groups',
        'entity_chats',
        'tasks',
        'work_other',
      ]).toContain(cat);
    }
    expect(notificationCategoryOf('urgent.message')).toBe('urgent');
    expect(notificationCategoryOf('chat.direct_message')).toBe('direct');
    expect(notificationCategoryOf('chat.mention')).toBe('mentions');
    expect(notificationCategoryOf('chat.thread_reply')).toBe('mentions');
    expect(notificationCategoryOf('chat.reaction')).toBe('reactions');
    expect(notificationCategoryOf('chat.group_message')).toBe('groups');
    expect(notificationCategoryOf('chat.group_message', 'conversation', 'high')).toBe('mentions');
    expect(notificationCategoryOf('chat.channel_post')).toBe('groups');
    expect(notificationCategoryOf('chat.channel_post', 'conversation', 'high')).toBe('mentions');
    expect(notificationCategoryOf('chat.task_message')).toBe('entity_chats');
    expect(notificationCategoryOf('chat.task_message', 'conversation', 'high')).toBe('mentions');
    expect(notificationCategoryOf('chat.letter_message')).toBe('entity_chats');
    expect(notificationCategoryOf('chat.letter_message', 'conversation', 'high')).toBe('mentions');
    expect(notificationCategoryOf('action.deadline', 'task')).toBe('tasks');
    expect(notificationCategoryOf('step_notice', 'task')).toBe('tasks');
    expect(notificationCategoryOf('step_notice', 'letter')).toBe('work_other');
    expect(notificationCategoryOf('action.press', 'letter')).toBe('work_other');
    expect(notificationCategoryOf('letter.arrived', 'letter')).toBe('work_other');
    expect(notificationCategoryOf('calendar.invited', 'calendar_event')).toBe('work_other');
  });

  it('дефолты: панель задач включает оперативные чаты, колокольчик скрывает личку/группы, реакции opt-in', () => {
    expect(DEFAULT_NOTIFICATION_CATEGORIES.direct).toEqual({
      bell: false,
      push: true,
      taskbar: true,
    });
    expect(DEFAULT_NOTIFICATION_CATEGORIES.groups).toEqual({
      bell: false,
      push: true,
      taskbar: true,
    });
    expect(DEFAULT_NOTIFICATION_CATEGORIES.reactions).toEqual({
      bell: false,
      push: false,
      taskbar: false,
    });
    expect(DEFAULT_NOTIFICATION_CATEGORIES.entity_chats).toEqual({
      bell: true,
      push: true,
      taskbar: true,
    });
    expect(DEFAULT_NOTIFICATION_CATEGORIES.tasks).toEqual({
      bell: true,
      push: true,
      taskbar: false,
    });
    expect(DEFAULT_NOTIFICATION_CATEGORIES.mentions).toEqual({
      bell: true,
      push: true,
      taskbar: true,
    });
    expect(DEFAULT_NOTIFICATION_CATEGORIES.work_other).toEqual({
      bell: true,
      push: true,
      taskbar: false,
    });
  });

  it('urgent всегда включён в колокольчике, пушах и на панели задач', () => {
    const allOff = {
      direct: { bell: false, push: false, taskbar: false },
      mentions: { bell: false, push: false, taskbar: false },
      reactions: { bell: false, push: false, taskbar: false },
      groups: { bell: false, push: false, taskbar: false },
      entity_chats: { bell: false, push: false, taskbar: false },
      tasks: { bell: false, push: false, taskbar: false },
      work_other: { bell: false, push: false, taskbar: false },
    };
    expect(isNotificationCategoryBellEnabled(allOff, 'urgent')).toBe(true);
    expect(isNotificationCategoryPushEnabled(allOff, 'urgent')).toBe(true);
    expect(isNotificationCategoryTaskbarEnabled(allOff, 'urgent')).toBe(true);
    expect(isNotificationCategoryBellEnabled(allOff, 'direct')).toBe(false);
    expect(isNotificationCategoryPushEnabled(allOff, 'reactions')).toBe(false);
    expect(isNotificationCategoryPushEnabled(allOff, 'tasks')).toBe(false);
    expect(isNotificationCategoryTaskbarEnabled(allOff, 'direct')).toBe(false);
    expect(isNotificationCategoryTaskbarEnabled(undefined, 'direct')).toBe(true);
    expect(isNotificationCategoryTaskbarEnabled(undefined, 'tasks')).toBe(false);
  });

  it('mergeNotificationCategories сохраняет дефолты для пропущенных, устаревших и битых полей', () => {
    const merged = mergeNotificationCategories({
      direct: { bell: true },
      groups: { push: false, bell: 'bad', taskbar: false },
      tasks: { taskbar: true },
      unknown: { bell: false },
    });
    expect(merged.direct).toEqual({ bell: true, push: true, taskbar: true });
    expect(merged.groups).toEqual({ bell: false, push: false, taskbar: false });
    expect(merged.tasks).toEqual({ bell: true, push: true, taskbar: true });
  });

  it('chatMessageNotificationCategory классифицирует живые сообщения чата', () => {
    expect(chatMessageNotificationCategory({ conversationType: 'group', urgent: true })).toBe(
      'urgent',
    );
    expect(chatMessageNotificationCategory({ conversationType: 'group', mentionedMe: true })).toBe(
      'mentions',
    );
    expect(chatMessageNotificationCategory({ conversationType: 'group', isReplyToMe: true })).toBe(
      'mentions',
    );
    expect(chatMessageNotificationCategory({ conversationType: 'direct', isReplyToMe: true })).toBe(
      'direct',
    );
    expect(chatMessageNotificationCategory({ conversationType: 'direct', mentionedMe: true })).toBe(
      'mentions',
    );
    expect(chatMessageNotificationCategory({ conversationType: 'direct' })).toBe('direct');
    expect(chatMessageNotificationCategory({ conversationType: 'task' })).toBe('entity_chats');
    expect(chatMessageNotificationCategory({ conversationType: 'letter' })).toBe('entity_chats');
    expect(chatMessageNotificationCategory({ conversationType: 'project_channel' })).toBe('groups');
    expect(
      chatMessageNotificationCategory({ conversationType: 'project_channel', threadRootId: 'r-1' }),
    ).toBe('mentions');
  });

  it('isNotificationPaused определяет активный режим концентрации по времени', () => {
    const now = new Date('2026-12-29T12:00:00.000Z');
    expect(isNotificationPaused(null, now)).toBe(false);
    expect(isNotificationPaused('2026-12-29T11:59:59.000Z', now)).toBe(false);
    expect(isNotificationPaused('2026-12-29T12:00:01.000Z', now)).toBe(true);
    expect(isNotificationPaused('not-a-date', now)).toBe(false);
  });
});
