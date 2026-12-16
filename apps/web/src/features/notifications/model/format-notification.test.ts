import { describe, expect, it } from 'vitest';
import type { Notification } from '@nodus/contracts';

import { presentFeedNotification, presentNotification } from './format-notification.js';

describe('presentNotification (#1626)', () => {
  it('просрочка срока задачи: убирает код ПП- и не дублирует «Срок», название сверху, причина снизу', () => {
    const view = presentNotification({
      kind: 'action.deadline',
      sourceType: 'task',
      preview: 'ПП-14784 · Разработать платформу NormaCore · до 14.12 18:00',
      conversationTitle: null,
      actorName: null,
    });

    expect(view.layout).toBe('entity');
    expect(view.title).toBe('Разработать платформу NormaCore');
    expect(view.title).not.toContain('ПП-14784');
    expect(view.reason).toBe('Истёк срок выполнения задачи · был до 14.12 18:00');
    expect(view.context).toBeNull();
  });

  it('перенос срока человеком: убирает код ПП- и показывает причину + автора снизу', () => {
    const view = presentNotification({
      kind: 'task.deadline_changed',
      sourceType: 'task',
      preview: 'ПП-11254 · Наполнение Trafory · до 22.12 17:00 · Запрос заказчика',
      conversationTitle: null,
      actorName: 'Иван Петров',
    });

    expect(view.layout).toBe('entity');
    expect(view.title).toBe('Наполнение Trafory');
    expect(view.reason).toBe('Срок изменён: до 22.12 17:00 · Запрос заказчика · Иван Петров');
  });

  it('встреча календаря: убирает дублирующий префикс «Приглашение на встречу: »', () => {
    const view = presentNotification({
      kind: 'calendar.invited',
      sourceType: 'calendar_event',
      preview: 'Приглашение на встречу: Согласование планировок',
      conversationTitle: null,
      actorName: 'Ирина Поломар',
    });

    expect(view.layout).toBe('entity');
    expect(view.title).toBe('Согласование планировок');
    expect(view.reason).toBe('Приглашение на встречу в календаре · Ирина Поломар');
  });

  it('чат: сохраняет формат автор → сообщение → беседа без лишнего префикса для лички', () => {
    const view = presentNotification({
      kind: 'chat.direct_message',
      sourceType: 'conversation',
      preview: 'Отправил смету',
      conversationTitle: null,
      actorName: 'Павел Климович',
    });

    expect(view.layout).toBe('chat');
    expect(view.title).toBe('Павел Климович');
    expect(view.reason).toBe('Отправил смету');
    expect(view.context).toBeNull();
  });

  it('использует явный subjectTitle при наличии', () => {
    const view = presentNotification({
      kind: 'action.assignment',
      sourceType: 'task',
      subjectTitle: 'Подготовить сервер',
      preview: 'Назначил вас ответственным',
      conversationTitle: null,
      actorName: 'Анна Петрова',
    });

    expect(view.title).toBe('Подготовить сервер');
    expect(view.reason).toBe('Назначил вас ответственным · Анна Петрова');
  });

  it('legacy-форматы задач: task.press_blocked, action.deadline без даты и task.assigned', () => {
    const blocked = presentNotification({
      kind: 'task.press_blocked',
      sourceType: 'task',
      preview: 'ПП-404 · Сдача проекта · Все сдали, мешает: нет акта',
      conversationTitle: null,
      actorName: null,
    });
    expect(blocked.title).toBe('Сдача проекта');
    expect(blocked.reason).toBe('Все сдали отметки, но переход заблокирован условиями: нет акта');

    const shortDeadline = presentNotification({
      kind: 'action.deadline',
      sourceType: 'task',
      preview: 'Просроченная задача',
      conversationTitle: null,
      actorName: null,
    });
    expect(shortDeadline.title).toBe('Просроченная задача');
    expect(shortDeadline.reason).toBe('Истёк срок выполнения задачи');

    const assigned = presentNotification({
      kind: 'action.assignment',
      sourceType: 'task',
      preview: 'ПП-12 · Новая задача',
      conversationTitle: null,
      actorName: 'Мария Сидорова',
    });
    expect(assigned.title).toBe('Новая задача');
    expect(assigned.reason).toContain('Мария Сидорова');
  });

  it('календарь с subjectTitle, RSVP и отцеплением ресурса в legacy-строках', () => {
    const withSubject = presentNotification({
      kind: 'calendar.event_updated',
      sourceType: 'calendar_event',
      subjectTitle: 'Технический совет',
      preview: 'Время перенесено на 15:00',
      conversationTitle: null,
      actorName: 'Олег Кузнецов',
    });
    expect(withSubject.title).toBe('Технический совет');
    expect(withSubject.reason).toBe('Время перенесено на 15:00 · Олег Кузнецов');

    const rsvp = presentNotification({
      kind: 'calendar.rsvp_changed',
      sourceType: 'calendar_event',
      preview: 'Не сможет: Планёрка · отпуск',
      conversationTitle: null,
      actorName: 'Анна Петрова',
    });
    expect(rsvp.title).toBe('Планёрка');
    expect(rsvp.reason).toBe('Ответ на приглашение: не сможет · отпуск · Анна Петрова');

    const detached = presentNotification({
      kind: 'calendar.resource_detached',
      sourceType: 'calendar_event',
      preview: 'Ресурс освобождён (Переговорка 2): Планёрка',
      conversationTitle: null,
      actorName: null,
    });
    expect(detached.title).toBe('Планёрка');
    expect(detached.reason).toBe('Ресурс освобождён: «Переговорка 2»');
  });

  it('проекты, письма, ресурсы, отсутствия, системные и групповые чаты', () => {
    const withSubjectOther = presentNotification({
      kind: 'project.action_required',
      sourceType: 'project',
      subjectTitle: 'ЖК Солнечный',
      preview: 'Проект ожидает ручного перевода стадии',
      conversationTitle: null,
      actorName: 'Иван Петров',
    });
    expect(withSubjectOther.title).toBe('ЖК Солнечный');

    const project = presentNotification({
      kind: 'project.stage_changed',
      sourceType: 'project',
      preview: 'Квартал А · Строительство',
      conversationTitle: null,
      actorName: null,
    });
    expect(project.title).toBe('Квартал А');
    expect(project.reason).toContain('«Строительство»');

    const letterArrived = presentNotification({
      kind: 'letter.arrived',
      sourceType: 'letter',
      preview: 'Входящее № 12-4 от заказчика',
      conversationTitle: null,
      actorName: null,
    });
    expect(letterArrived.title).toBe('Входящее № 12-4 от заказчика');

    const letterStep = presentNotification({
      kind: 'letter.send_failed',
      sourceType: 'letter',
      preview: 'Согласовать к пятнице',
      conversationTitle: null,
      actorName: 'Директор',
    });
    expect(letterStep.reason).toContain('Согласовать к пятнице · Директор');

    const resource = presentNotification({
      kind: 'resource.booking_decision',
      sourceType: 'resource_booking',
      preview: 'Нивелир · Объект 4',
      conversationTitle: null,
      actorName: 'Кладовщик',
    });
    expect(resource.title).toBe('Нивелир');
    expect(resource.reason).toContain('Объект 4 · Кладовщик');

    const resourceSingle = presentNotification({
      kind: 'resource.booking_return_due',
      sourceType: 'resource_booking',
      preview: '',
      conversationTitle: null,
      actorName: null,
    });
    expect(resourceSingle.title).toBeTruthy();

    const absence = presentNotification({
      kind: 'absence.approved',
      sourceType: 'absence',
      preview: 'Иван Петров: Отпуск · 10–20 дек',
      conversationTitle: null,
      actorName: null,
    });
    expect(absence.title).toBe('Иван Петров: Отпуск');
    expect(absence.reason).toContain('10–20 дек');

    const system = presentNotification({
      kind: 'rule_disabled',
      sourceType: 'workflow',
      preview: 'Превышен лимит шагов',
      conversationTitle: null,
      actorName: null,
    });
    expect(system.reason).toBe('Превышен лимит шагов');

    const mention = presentNotification({
      kind: 'chat.mention',
      sourceType: 'message',
      preview: 'Посмотри смету',
      conversationTitle: 'Проект-24',
      actorName: 'Мария Сидорова',
    });
    expect(mention.reason).toBe('Упоминание: Посмотри смету');
    expect(mention.context).toBe('Проект-24');

    const thread = presentNotification({
      kind: 'chat.thread_reply',
      sourceType: 'message',
      preview: 'Готово',
      conversationTitle: 'Общий',
      actorName: 'Иван',
    });
    expect(thread.reason).toBe('Ответ в обсуждении: Готово');

    const edited = presentNotification({
      kind: 'chat.message_edited',
      sourceType: 'message',
      preview: 'Исправил цифру',
      conversationTitle: null,
      actorName: 'Иван',
    });
    expect(edited.reason).toBe('Изменено: Исправил цифру');
  });

  it('presentFeedNotification корректно адаптирует Notification из ленты Центра', () => {
    const feedItem = {
      id: 'n-1',
      userId: 'u-1',
      kind: 'mail.sync_failed',
      priority: 'medium',
      sourceType: 'mail',
      sourceId: 'm-1',
      subjectTitle: null,
      preview: 'Ошибка IMAP',
      urgentText: null,
      conversationId: null,
      conversationTitle: null,
      threadRootId: null,
      sourceSeq: null,
      actor: { id: 'u-2', displayName: 'Админ', avatarUrl: null },
      isRead: false,
      readAt: null,
      createdAt: '2026-12-16T10:00:00.000Z',
    } as unknown as Notification;
    const view = presentFeedNotification(feedItem);
    expect(view.layout).toBe('entity');
    expect(view.reason).toBe('Ошибка IMAP · Админ');
  });
});
