import type { NotificationSnapshot } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { presentNotification } from '../notifications/format-notification.js';
import { desktopFlashTaskbar, desktopShowPopup, isDesktopShell } from './desktop-bridge.js';
import { resolveAvatarUrl } from './desktop-notify.js';
import {
  redactedPopupPreview,
  redactedPopupTitle,
  shouldMaskDesktopPopup,
} from './popup-privacy.js';

/**
 * Попап оболочки о почте (#618, В4, W15-12): событие журнала `letter.arrived`
 * в десктоп-оболочке поднимает попап с темой письма (конфиденциальные письма
 * обезличиваются по политике ADR-0064); клик открывает карточку (`open-letter`).
 */
export function notifyDesktopLetter(snapshot: NotificationSnapshot): void {
  if (!isDesktopShell()) return;
  if (snapshot.kind !== 'letter.arrived') return;
  const meId = useAuthStore.getState().user?.id ?? null;
  if (meId === null || snapshot.userId !== meId) return; // чужие будила
  const masked = shouldMaskDesktopPopup(snapshot.masked);
  const view = masked ? null : presentNotification(snapshot);
  void desktopShowPopup({
    id: snapshot.notificationId,
    letterId: snapshot.sourceId,
    title: masked ? redactedPopupTitle(false) : view!.title.slice(0, 200),
    preview: masked ? redactedPopupPreview('letter') : view!.reason.slice(0, 500),
    urgent: false,
    priority: 'medium',
    canReply: false,
  });
  void desktopFlashTaskbar(false);
}

/** Попап шага «Уведомить» по письму (#463, W15-12): при `masked` скрывает тему и автора. */
export function notifyDesktopLetterNotice(snapshot: NotificationSnapshot): void {
  if (!isDesktopShell()) return;
  if (snapshot.kind !== 'step_notice' || snapshot.sourceType !== 'letter') return;
  const meId = useAuthStore.getState().user?.id ?? null;
  if (meId === null || snapshot.userId !== meId) return;
  const masked = shouldMaskDesktopPopup(snapshot.masked);
  const view = !masked && snapshot.subjectTitle ? presentNotification(snapshot) : null;
  void desktopShowPopup({
    id: snapshot.notificationId,
    letterId: snapshot.sourceId,
    title: masked
      ? redactedPopupTitle(false)
      : (view ? view.title : snapshot.preview || ui.notifications.kindTitles.step_notice).slice(
          0,
          200,
        ),
    preview: masked
      ? redactedPopupPreview('letter')
      : (view ? view.reason : (snapshot.actorName ?? '')).slice(0, 500),
    avatarUrl: masked ? undefined : resolveAvatarUrl(snapshot.actorAvatarUrl),
    urgent: false,
    priority: 'medium',
    canReply: false,
  });
  void desktopFlashTaskbar(false);
}
