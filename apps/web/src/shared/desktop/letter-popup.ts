import type { NotificationSnapshot } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { presentNotification } from '../notifications/format-notification.js';
import { desktopFlashTaskbar, desktopShowPopup, isDesktopShell } from './desktop-bridge.js';
import { resolveAvatarUrl } from './desktop-notify.js';

/**
 * Попап оболочки о почте (#618, В4: «по каждому новому письму… не хуже
 * аутлука»): событие журнала `letter.arrived` в десктоп-оболочке поднимает
 * попап с темой письма; клик открывает карточку (open-letter), ответа из
 * попапа нет (canReply=false — письмо не чат). Правила тишины чата не
 * применяются: «смотрю в источник» для почты нет, каждое письмо звенит.
 * Мягкое мигание таскбара (не urgent — критичный режим не нужен).
 */
export function notifyDesktopLetter(snapshot: NotificationSnapshot): void {
  if (!isDesktopShell()) return;
  if (snapshot.kind !== 'letter.arrived') return;
  const meId = useAuthStore.getState().user?.id ?? null;
  if (meId === null || snapshot.userId !== meId) return; // чужие будила
  const view = presentNotification(snapshot);
  void desktopShowPopup({
    id: snapshot.notificationId,
    letterId: snapshot.sourceId,
    title: view.title.slice(0, 200),
    preview: view.reason.slice(0, 500),
    urgent: false,
    priority: 'medium',
    canReply: false,
  });
  void desktopFlashTaskbar(false);
}

/** Попап шага «Уведомить» по письму (#463): при наличии `subjectTitle` сверху
 *  показывается тема письма и причина снизу; иначе legacy-текст шага заголовком. */
export function notifyDesktopLetterNotice(snapshot: NotificationSnapshot): void {
  if (!isDesktopShell()) return;
  if (snapshot.kind !== 'step_notice' || snapshot.sourceType !== 'letter') return;
  const meId = useAuthStore.getState().user?.id ?? null;
  if (meId === null || snapshot.userId !== meId) return;
  const view = snapshot.subjectTitle ? presentNotification(snapshot) : null;
  void desktopShowPopup({
    id: snapshot.notificationId,
    letterId: snapshot.sourceId,
    title: (view ? view.title : snapshot.preview || ui.notifications.kindTitles.step_notice).slice(
      0,
      200,
    ),
    preview: (view ? view.reason : (snapshot.actorName ?? '')).slice(0, 500),
    avatarUrl: resolveAvatarUrl(snapshot.actorAvatarUrl),
    urgent: false,
    priority: 'medium',
    canReply: false,
  });
  void desktopFlashTaskbar(false);
}
