import type { MouseEvent } from 'react';
import type { Notification } from '@nodus/contracts';

import { router } from '../../../app/router.js';
import { useOpenCard } from '../../../app/shell/use-card-stack.js';
import type { SourceRect } from '../../../app/shell/slider-panel.js';
import { requestMessageJump } from '../../../shared/chat/jump-store.js';
import {
  stageMessengerConversation,
  stageMessengerThread,
} from '../../../shared/chat/messenger-nav.js';
import {
  hasActiveTabRouterAdapter,
  navigateActiveTab,
} from '../../../shared/lib/active-tab-router.js';
import { useReadNotification } from '../api/notifications-api.js';
import { useNotificationDetailStore } from './detail-store.js';

/**
 * Клик по уведомлению (#100, #1199): сразу открыть источник — карточку
 * сущности (чат/задачу/письмо) поверх текущего экрана, не уводя со страницы;
 * окно Центра уведомлений при этом закрывается. Чтение сообщения в чате
 * гасит уведомление и счётчик чата на сервере (`chat.message_read`).
 * Для важных (`urgent`) и записей без источника открывается встроенный ридер
 * внутри окна Центра — без редиректа на Главную.
 */
export function useOpenNotification(options?: {
  /** true — клик пришёл из списка Центра (в ридере появится возврат к списку). */
  fromList?: boolean;
}): (item: Notification, sourceRect?: SourceRect) => void {
  const openCard = useOpenCard();
  const read = useReadNotification();
  const fromList = options?.fromList ?? false;
  return (item, sourceRect) => {
    const card = item.priority === 'urgent' ? null : sourceCardOf(item);
    if (card) {
      useNotificationDetailStore.getState().closeCenter();
      openSourceCard(openCard, card, item.threadRootId, sourceRect, item.messageId);
      return;
    }
    const section = item.priority === 'urgent' ? null : sourceSectionOf(item);
    if (section && item.sourceType === 'absence') {
      if (item.readAt === null) read.mutate(item.id);
      useNotificationDetailStore.getState().closeCenter();
      openSourceSection(item);
      return;
    }
    openNotificationReader(item.id, fromList, item);
  };
}

/** Открыть карточку мессенджер-источника; тред уведомления пристаивается
 *  к карточке (messenger-nav) и раскрывается окном треда (#300); прыжок к
 *  сообщению-причине — jump-резидентом ленты/треда (#1072). */
export function openSourceCard(
  openCard: (ref: SourceCard, sourceRect?: SourceRect) => void,
  card: SourceCard,
  threadRootId: string | null,
  sourceRect?: SourceRect,
  messageId?: string | null,
): void {
  // Внешнее открытие беседы (уведомление): карточка обязана сразу встать на
  // вкладку по типу беседы — чат задачи/письма в списке «Чатов» отсутствует
  // (#719). Тип известен лишь телу мессенджера после разрешения беседы.
  if (card.kind === 'messenger') {
    stageMessengerConversation(card.id);
    if (threadRootId) stageMessengerThread(card.id, threadRootId);
    if (messageId) requestMessageJump(card.id, messageId, threadRootId);
  }
  openCard(card, sourceRect);
}

/** Открыть встроенный ридер в глобальном окне Центра уведомлений (#1199):
 *  текущая страница и стек карточек пользователя остаются нетронутыми.
 *  Снимок `snapshot` сохраняет запись из поиска/пагинации вне первой страницы `all`. */
export function openNotificationReader(
  id: string,
  fromList = false,
  snapshot?: Notification,
): void {
  useNotificationDetailStore.getState().open(id, fromList, snapshot ?? null);
}

/** Раздел-источник уведомления без слайдера: «Автоматизация» (правило процесса, #1110)
 *  или «Компания → Отсутствия» с открытием окна «Заявки» (#1485). */
export type SourceSection =
  | {
      to: '/automation';
      search: { workflow: string; rule?: string };
    }
  | {
      to: '/company';
      search: { view: 'absences'; requests: 'inbox' | 'mine'; requestId: string };
    };

/** Виды уведомлений отсутствий, ведущие на вкладку «Входящие» кадровика (#1485). */
const ABSENCE_INBOX_KINDS = new Set<string>([
  'absence.requested',
  'absence.requested_urgent',
  'absence.reminder_hr',
  'absence.reminder_urgent',
]);

export function sourceSectionOf(
  item: Pick<Notification, 'sourceType'> & {
    sourceId?: string;
    kind?: Notification['kind'];
    ruleId?: string | null;
  },
): SourceSection | null {
  if (item.sourceType === 'absence' && item.sourceId) {
    const requests = item.kind && ABSENCE_INBOX_KINDS.has(item.kind) ? 'inbox' : 'mine';
    return {
      to: '/company',
      search: { view: 'absences', requests, requestId: item.sourceId },
    };
  }
  if (item.sourceType !== 'workflow' || !item.sourceId) return null;
  const search: { workflow: string; rule?: string } = { workflow: item.sourceId };
  if (item.kind === 'rule_disabled' && item.ruleId) search.rule = item.ruleId;
  return { to: '/automation', search };
}

/** Переход к разделу-источнику (ссылка ридера: карточки у него нет). */
export function openSourceSection(
  item: Pick<Notification, 'sourceType'> & {
    sourceId?: string;
    kind?: Notification['kind'];
    ruleId?: string | null;
  },
): void {
  const section = sourceSectionOf(item);
  if (!section) return;
  if (hasActiveTabRouterAdapter()) {
    navigateActiveTab({ to: section.to, search: section.search });
    return;
  }
  void router.navigate({ to: section.to, search: section.search });
}

type SourceCard = {
  kind: 'messenger' | 'task' | 'letter' | 'project' | 'booking' | 'meeting';
  id: string;
};

/** Карточка-источник уведомления; null — источника нет (встроенный ридер).
 *  Принимает и полное уведомление, и снимок тоста: клиентские копии маппинга
 *  sourceType → карточка обязаны совпадать (иначе тост письма уводил в ридер). */
export function sourceCardOf(
  item: Pick<Notification, 'conversationId' | 'sourceId'> & {
    sourceType?: Notification['sourceType'];
    /** Вид уведомления: удалённая задача не имеет живого источника (#1545). */
    kind?: Notification['kind'];
  },
): SourceCard | null {
  // Удалённая задача (#1545): карточки больше нет — уведомление открывается
  // во встроенном ридере, без 404-слайдера.
  if (item.kind === 'task.deleted') return null;
  if (item.conversationId) return { kind: 'messenger', id: item.conversationId };
  if (item.sourceType === 'task') return { kind: 'task', id: item.sourceId };
  if (item.sourceType === 'letter') return { kind: 'letter', id: item.sourceId };
  if (item.sourceType === 'project') return { kind: 'project', id: item.sourceId };
  if (item.sourceType === 'resource_booking') return { kind: 'booking', id: item.sourceId };
  if (item.sourceType === 'calendar_event') return { kind: 'meeting', id: item.sourceId };
  return null;
}

/** Rect строки-источника для раскрытия карточки сущности из места клика. */
export function rowSourceRect(e: MouseEvent<HTMLElement>): SourceRect | undefined {
  const el = e.currentTarget.closest('article') ?? e.currentTarget;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}
