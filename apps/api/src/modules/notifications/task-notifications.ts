import {
  isFinalState,
  isOpenState,
  isReviewState,
  ui,
  type NotificationKind,
} from '@nodus/contracts';

import { companyDateTimeRu } from '../../core/time/company-time.js';

/**
 * Адресаты уведомлений о задачах (#37, #1626) — чистая функция над событием task.*
 * (I3: notifications знает только payload события, не таблицы задач).
 * Сам себе не уведомляется; наблюдатели — без звука (их канал — чат задачи).
 * Смены состояния — по фазам контракта (ADR-0020, дополнение 2).
 * Для 2-строчных карточек (#1626) возвращаются отдельно название задачи
 * (`subjectTitle`, без кода «ПП-») и причина уведомления (`preview`).
 */
export interface TaskNotice {
  userId: string;
  kind: NotificationKind;
  subjectTitle: string;
  preview: string;
}

type Payload = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

export function taskNotices(type: string, p: Payload, actorId: string | null): TaskNotice[] {
  const title = str(p.title)?.trim() || str(p.toStageName)?.trim() || '';
  const subjectTitle = title || ui.notifications.defaultTaskTitle;
  const out = new Map<string, TaskNotice>();
  const add = (
    userId: string | null,
    kind: NotificationKind,
    preview: string = ui.notifications.reasonByKind[kind],
  ) => {
    if (userId && userId !== actorId && !out.has(userId)) {
      out.set(userId, { userId, kind, subjectTitle, preview });
    }
  };
  switch (type) {
    case 'task.created':
      // Решающие начального статуса (#1616): первыми, чтобы «Ждёт вашего решения»
      // побеждало при совпадении с другими ролями.
      for (const id of ids(p.deciderIds)) add(id, 'action.decision');
      add(str(p.assigneeId), 'action.assignment');
      for (const id of ids(p.coexecutorIds)) add(id, 'action.assignment');
      for (const id of ids(p.roleActionUserIds)) add(id, 'task.stage_action');
      break;
    case 'task.assigned':
      add(str(p.assigneeId), 'action.assignment');
      break;
    case 'task.participants_changed':
      if (p.silent === true) break;
      for (const a of Array.isArray(p.added) ? (p.added as Payload[]) : []) {
        if (a.role === 'coexecutor') add(str(a.userId), 'action.assignment');
        else if (a.role === 'observer') add(str(a.userId), 'task.observer_added');
      }
      break;
    case 'task.stage_changed': {
      // Фоновый перенос публикации маршрута — не действие человека: без звука.
      if (p.cause === 'workflow_migration') break;
      // Решающие нового статуса (#433): «Ждёт вашего решения» — первыми,
      // чтобы их kind побеждал при совпадении с другими адресатами.
      for (const id of ids(p.deciderIds)) add(id, 'action.decision');
      const from = str(p.fromState) ?? '';
      const to = str(p.toState) ?? '';
      // Вход в «Итог» из незавершённого (add исключает нажавшего):
      // «отменена» — исполнителю и соисполнителям; «отклонена» — автору и
      // исполнителю (#430); утверждение (с этапа «Утверждение») — исполнителю
      // «работа принята»; «выполнена» без утверждения — постановщику.
      if (isFinalState(to) && !isFinalState(from)) {
        if (str(p.toStageOutcome) === 'cancelled') {
          add(str(p.assigneeId), 'task.cancelled');
          for (const id of ids(p.coexecutorIds)) add(id, 'task.cancelled');
        } else if (str(p.toStageOutcome) === 'rejected') {
          // Отказ утверждающего (#430): автору и исполнителю; нажавший
          // (утверждающий) исключается общим правилом add.
          add(str(p.creatorId), 'task.rejected');
          add(str(p.assigneeId), 'task.rejected');
        } else if (isReviewState(from)) {
          add(str(p.assigneeId), 'task.approved');
        } else {
          add(str(p.creatorId), 'task.completed');
        }
      }
      // Вход в этап «Утверждение» — утверждающему (в #378 — постановщик).
      if (isReviewState(to) && !isReviewState(from)) {
        add(str(p.creatorId), 'task.awaiting_approval');
      }
      if (!isOpenState(from) && isOpenState(to)) add(str(p.assigneeId), 'task.returned');
      // Держатели кнопок нового статуса по условию `role_in` (#1416):
      // добавляются последними, чтобы не перебивать более точный kind выше.
      for (const id of ids(p.roleActionUserIds)) add(id, 'task.stage_action');
      break;
    }
    case 'task.updated': {
      // Смена срока (#996, #1416): только фактическая правка — пустое сохранение
      // карточки приходит как `fields: ['deadline']` без маркера. Если срок
      // менялся под замком с причиной (`lockReason`), включаем её в превью.
      if (p.deadlineChanged !== true) break;
      const deadline = str(p.deadline);
      const lockReason = str(p.lockReason)?.trim();
      const basePreview = deadline
        ? `${ui.notifications.deadlineChangedPrefix} до ${companyDateTimeRu(new Date(deadline))}`
        : 'Срок снят';
      const preview = lockReason ? `${basePreview} · ${lockReason}` : basePreview;
      add(str(p.assigneeId), 'task.deadline_changed', preview);
      add(str(p.creatorId), 'task.deadline_changed', preview);
      // Наблюдатели — без уведомлений (их канал — чат задачи), поэтому
      // адресуем по ролям из снимка события, а не по `audience`.
      for (const id of ids(p.coexecutorIds)) add(id, 'task.deadline_changed', preview);
      break;
    }
    case 'task.deleted':
      // Задачу удалили (#1545): ответственному и соисполнителям; актёр
      // (постановщик) исключается общим правилом add, наблюдатели — нет.
      add(str(p.assigneeId), 'task.deleted');
      for (const id of ids(p.coexecutorIds)) add(id, 'task.deleted');
      break;
    case 'task.deadline_soon': {
      // Напоминание за 1 рабочий день (#1676): исполнителю и соисполнителям,
      // без постановщика и наблюдателей; без Web Push на телефон (WEB_PUSH_EXCLUDED_KINDS).
      // Defence-in-depth для секретных проектов: при наличии audience не выходим за её пределы.
      const allowed = Array.isArray(p.audience) ? new Set(ids(p.audience)) : null;
      const deadline = str(p.deadline);
      const soonPreview = deadline
        ? `${ui.notifications.reasonByKind['task.deadline_soon']} · ${ui.notifications.deadlineSoonPrefix} ${companyDateTimeRu(new Date(deadline))}`
        : ui.notifications.reasonByKind['task.deadline_soon'];
      const assigneeId = str(p.assigneeId);
      if (assigneeId && (!allowed || allowed.has(assigneeId))) {
        add(assigneeId, 'task.deadline_soon', soonPreview);
      }
      for (const id of ids(p.coexecutorIds)) {
        if (!allowed || allowed.has(id)) add(id, 'task.deadline_soon', soonPreview);
      }
      break;
    }
    case 'task.overdue': {
      // Defence-in-depth для секретных проектов (#1676): при наличии audience не выходим за её пределы.
      const allowed = Array.isArray(p.audience) ? new Set(ids(p.audience)) : null;
      const deadline = str(p.deadline);
      const overduePreview = deadline
        ? `${ui.notifications.reasonByKind['action.deadline']} · ${ui.notifications.deadlineWasPrefix} ${companyDateTimeRu(new Date(deadline))}`
        : ui.notifications.reasonByKind['action.deadline'];
      const assigneeId = str(p.assigneeId);
      const creatorId = str(p.creatorId);
      if (assigneeId && (!allowed || allowed.has(assigneeId))) {
        add(assigneeId, 'action.deadline', overduePreview);
      }
      if (creatorId && (!allowed || allowed.has(creatorId))) {
        add(creatorId, 'action.deadline', overduePreview);
      }
      break;
    }
    case 'task.press_requested':
      // «Все сотрудники» — анти-спам: запрос виден в «Моих задачах», без
      // персональных уведомлений на весь штат. «Уже сдал» на старте нет.
      if (p.broadcast === true) break;
      for (const id of ids(p.participantIds)) add(id, 'action.press');
      break;
    case 'task.press_returned':
      // Возврат — адресное действие даже в broadcast-раунде. Нажавший
      // (ответственный) себе не уведомляется общим правилом add.
      for (const id of ids(p.userIds)) add(id, 'task.press_returned');
      break;
    case 'task.press_blocked': {
      // В1: ответственному — «Все сдали, мешает: …». Он мог нажать последним,
      // поэтому общий фильтр self-notify здесь не применяем.
      const reasons = Array.isArray(p.reasons)
        ? p.reasons.filter((reason): reason is string => typeof reason === 'string')
        : [];
      const preview =
        reasons.length > 0
          ? `Все сдали, мешает: ${reasons.join('; ')}`
          : ui.notifications.reasonByKind['task.press_blocked'];
      for (const id of ids(p.audience)) {
        if (id) out.set(id, { userId: id, kind: 'task.press_blocked', subjectTitle, preview });
      }
      break;
    }
  }
  return [...out.values()];
}
