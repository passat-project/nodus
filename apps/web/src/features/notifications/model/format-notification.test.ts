import { describe, expect, it } from 'vitest';

import { presentNotification } from './format-notification.js';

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
});
