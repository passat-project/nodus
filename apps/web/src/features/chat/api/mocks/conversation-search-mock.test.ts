import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { demoConversations } from '../../../../shared/mocks/data/chat.js';
import { userIds } from '../../../../shared/mocks/data/users.js';
import {
  classifyConversationSearchMatch,
  matchesConversationSearch,
} from './conversation-search-mock.js';

/**
 * #956: мок `GET /chat/conversations?search=` обязан повторять сервер —
 * название, участники, название/номер задачи, тема/номер письма. Иначе
 * дневной контур :5173 перестаёт фильтровать список после перевода фронта
 * на серверный поиск (паритет моков, patterns.md).
 */
describe('мок поиска бесед (#956)', () => {
  const taskChat = demoConversations.find((c) => c.type === 'task' && c.task);
  const letterChat = demoConversations.find((c) => c.type === 'letter' && c.letter);

  it('находит чат задачи по названию, номеру и префиксу ПП', () => {
    expect(taskChat?.task).toBeDefined();
    const task = taskChat!.task!;
    expect(matchesConversationSearch(taskChat!, task.title.slice(0, 12))).toBe(true);
    expect(matchesConversationSearch(taskChat!, String(task.number))).toBe(true);
    expect(matchesConversationSearch(taskChat!, `ПП-${task.number}`)).toBe(true);
  });

  it('находит чат письма по теме и регистрационному номеру', () => {
    const letter = letterChat!.letter!;
    expect(letter.subject).not.toBeNull();
    if (!letter.subject) return;
    expect(matchesConversationSearch(letterChat!, letter.subject.slice(0, 10))).toBe(true);
    if (letter.regNumber) {
      expect(matchesConversationSearch(letterChat!, letter.regNumber)).toBe(true);
    }
  });

  it('находит по имени участника и регистронезависимо', () => {
    const member = taskChat!.membersPreview[0]!;
    expect(matchesConversationSearch(taskChat!, member.displayName.toUpperCase())).toBe(true);
  });

  it('пустой запрос пропускает всё, несовпадение — нет', () => {
    expect(matchesConversationSearch(taskChat!, '   ')).toBe(true);
    expect(matchesConversationSearch(taskChat!, 'нет-такого-слова-42')).toBe(false);
  });

  it('находит своё «Избранное» по названию (подстрока, любой регистр) и не находит чужое (#1800)', () => {
    const ownerId = userIds.klimovich;
    const notes = demoConversations.find(
      (c) =>
        c.type === 'direct' && c.membersPreview.length === 1 && c.membersPreview[0]?.id === ownerId,
    );
    expect(notes).toBeDefined();

    expect(classifyConversationSearchMatch(notes!, ui.chat.notes, ownerId)).toBe('direct');
    expect(classifyConversationSearchMatch(notes!, ui.chat.notes.toLowerCase(), ownerId)).toBe(
      'direct',
    );
    expect(classifyConversationSearchMatch(notes!, 'избран', ownerId)).toBe('direct');
    expect(classifyConversationSearchMatch(notes!, ui.chat.notes, 'viewer-other')).toBeNull();

    // Обычная личка (один собеседник, не «Избранное») словом «Избранное» не находится.
    const normalDirect = demoConversations.find(
      (c) =>
        c.type === 'direct' && c.membersPreview.length === 1 && c.membersPreview[0]?.id !== ownerId,
    );
    expect(normalDirect).toBeDefined();
    expect(classifyConversationSearchMatch(normalDirect!, ui.chat.notes, ownerId)).toBeNull();

    const taskChat = demoConversations.find((c) => c.type === 'task' && c.task);
    expect(classifyConversationSearchMatch(taskChat!, ui.chat.notes, ownerId)).toBeNull();
  });

  it('классифицирует личный чат и совпадение названия как direct, а группу по участнику — как member (#1196)', () => {
    const directChat = demoConversations.find(
      (c) => c.type === 'direct' && c.membersPreview.length > 0,
    );
    const groupChat = demoConversations.find(
      (c) => (c.type === 'group' || c.type === 'project_channel') && c.membersPreview.length > 0,
    );
    expect(directChat).toBeDefined();
    expect(groupChat).toBeDefined();

    const peer = directChat!.membersPreview[0]!;
    expect(classifyConversationSearchMatch(directChat!, peer.displayName, 'viewer-other')).toBe(
      'direct',
    );
    // Поиск по имени самого зрителя не должен матчить чужой личный чат.
    expect(classifyConversationSearchMatch(directChat!, peer.displayName, peer.id)).toBe(
      directChat!.membersPreview.length === 1 ? 'direct' : null,
    );

    const groupTitle = groupChat!.title!;
    expect(classifyConversationSearchMatch(groupChat!, groupTitle, 'viewer-other')).toBe('direct');

    const groupMember = groupChat!.membersPreview.find(
      (m) => !groupTitle.toLowerCase().includes(m.displayName.toLowerCase()),
    );
    if (groupMember) {
      expect(
        classifyConversationSearchMatch(groupChat!, groupMember.displayName, 'viewer-other'),
      ).toBe('member');
      expect(
        classifyConversationSearchMatch(groupChat!, groupMember.displayName, groupMember.id),
      ).toBeNull();
    }
  });
});
