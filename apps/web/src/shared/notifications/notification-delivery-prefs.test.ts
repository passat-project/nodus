import { afterEach, describe, expect, it } from 'vitest';

import {
  getNotificationDeliveryPrefs,
  isDeliveryDndActive,
  resetNotificationDeliveryPrefs,
  shouldSuppressDesktopChatPopup,
  syncNotificationDeliveryPrefs,
} from './notification-delivery-prefs.js';

describe('notification-delivery-prefs (#2021)', () => {
  afterEach(() => {
    resetNotificationDeliveryPrefs();
  });

  it('подавляет живые десктоп-попапы в окне DND, во время паузы и при выключенном push категории, но пропускает urgent', () => {
    const day = new Date('2026-12-29T10:00:00.000Z'); // 13:00 Минск
    const night = new Date('2026-12-29T21:00:00.000Z'); // 00:00 Минск

    syncNotificationDeliveryPrefs({
      dndEnabled: true,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: null,
      categories: {
        direct: { bell: false, push: true, taskbar: true },
        mentions: { bell: true, push: true, taskbar: true },
        reactions: { bell: false, push: false, taskbar: false },
        groups: { bell: false, push: false, taskbar: true },
        entity_chats: { bell: true, push: true, taskbar: true },
        tasks: { bell: true, push: true, taskbar: false },
        work_other: { bell: true, push: true, taskbar: false },
      },
    });

    expect(isDeliveryDndActive(getNotificationDeliveryPrefs(), night)).toBe(true);
    expect(shouldSuppressDesktopChatPopup({ conversationType: 'direct' }, night)).toBe(true);
    expect(
      shouldSuppressDesktopChatPopup({ conversationType: 'direct', urgent: true }, night),
    ).toBe(false);

    // Днём: группы выключены (push: false), личка и чаты задач — включены
    expect(shouldSuppressDesktopChatPopup({ conversationType: 'group' }, day)).toBe(true);
    expect(
      shouldSuppressDesktopChatPopup({ conversationType: 'group', mentionedMe: true }, day),
    ).toBe(false);
    expect(shouldSuppressDesktopChatPopup({ conversationType: 'task' }, day)).toBe(false);
    expect(shouldSuppressDesktopChatPopup({ conversationType: 'direct' }, day)).toBe(false);

    // Во время активной паузы — подавляется всё, кроме urgent
    syncNotificationDeliveryPrefs({ pauseUntil: '2026-12-29T11:00:00.000Z' });
    expect(shouldSuppressDesktopChatPopup({ conversationType: 'direct' }, day)).toBe(true);
    expect(shouldSuppressDesktopChatPopup({ conversationType: 'direct', urgent: true }, day)).toBe(
      false,
    );
  });
});
