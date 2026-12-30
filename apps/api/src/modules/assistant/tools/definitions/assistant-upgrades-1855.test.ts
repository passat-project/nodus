import { describe, expect, it } from 'vitest';

import { ASSISTANT_LIMITS } from '@nodus/contracts';

import { finalize, listBlock } from '../projections.js';
import { chatMessagesTool } from './chat.tools.js';
import { counterpartiesListTool } from './counterparties.tools.js';
import { dictionariesItemsTool } from './dictionaries.tools.js';
import { directoryBirthdaysTool, directoryGetUserTool } from './directory.tools.js';
import { lettersAttachmentsTool } from './letters.tools.js';
import { lettersTransitionTool } from './letters-write.tools.js';
import { projectsStructureTool } from './projects.tools.js';
import { tasksTimeSummaryTool } from './tasks-time-summary.tools.js';
import { tasksGetTool, tasksListTool } from './tasks.tools.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';

/**
 * Регрессионные тесты улучшений инструментов ИИ-ассистента (#1855, #1924):
 * - день рождения без года + ближайшие именинники;
 * - подзадачи и чек-лист с UUID в tasks.get/tasks.list;
 * - сводка трудозатрат tasks.time_summary;
 * - messageId и реакции в chat.messages;
 * - UUID в проекциях (#1924 W2-06-5) и form/override в letters.transition (W2-06-1);
 * - сохранение хвостового cursor при обрезке finalize().
 */
describe('Прокачка инструментов и проекций ассистента (#1855, #1924)', () => {
  it('directory.get_user выводит день и месяц рождения БЕЗ года (#999/#1855)', () => {
    const { text } = directoryGetUserTool.project!(
      {
        id: U1,
        displayName: 'Петров Пётр',
        email: 'petrov@test.local',
        birthDate: '1988-09-03',
        status: 'active',
      } as never,
      { id: U1 },
    );
    expect(text).toContain('День рождения: 3 сен');
    expect(text).not.toContain('1988');
  });

  it('directory.birthdays строит окно по поясу Минска, помечает обрезку > 45 дн. и скрывает год рождения', () => {
    const req = directoryBirthdaysTool.build!({
      from: '2026-12-30',
      to: '2027-01-10',
      daysAhead: 14,
    });
    expect(req.path).toBe('/calendar/layers/birthdays');
    expect(req.query?.from).toBe('2026-12-29T21:00:00.000Z');
    expect(req.query?.to).toBe('2027-01-10T21:00:00.000Z');
    const { text } = directoryBirthdaysTool.project!(
      {
        items: [{ date: '2027-01-05', user: { id: U1, displayName: 'Сидорова Анна' } }],
      } as never,
      { from: '2026-12-30', to: '2027-04-01', daysAhead: 14 },
    );
    expect(text).toContain('окно ограничено 45 днями');
    expect(text).toContain('5 янв — Сидорова Анна');
    expect(text).toContain(U1);
    expect(text).not.toContain('2027');
  });

  it('tasks.list пробрасывает parentId/hasSubtasks и показывает родителя в строке', () => {
    const req = tasksListTool.build!({
      scope: 'mine',
      parentId: U1,
      hasSubtasks: true,
      limit: 10,
    });
    expect(req.query?.parentId).toBe(U1);
    expect(req.query?.hasSubtasks).toBe('true');

    const { text } = tasksListTool.project!(
      {
        items: [
          {
            id: U2,
            number: 15,
            title: 'Подзадача',
            parentId: U1,
            parentNumber: 10,
            stage: { name: 'В работе', outcome: null },
          },
        ],
        nextCursor: 'tok_page_2',
      } as never,
      { scope: 'mine', limit: 10 },
    );
    expect(text).toContain('подзадача к №10');
    expect(text).toContain('показана страница, есть ещё');
    expect(text).toContain('cursor: tok_page_2');
  });

  it('tasks.get выводит родителя, подзадачи и пункты чек-листа с UUID (#1855, #1924)', () => {
    const { text } = tasksGetTool.project!(
      {
        id: U1,
        number: 10,
        title: 'Главная задача',
        parentId: U2,
        parentNumber: 5,
        parentTitle: 'Родитель',
        stage: { name: 'В работе', outcome: null },
        checklist: [{ id: U3, text: 'Проверить чертёж', done: false }],
        subtasks: [
          {
            id: U3,
            number: 11,
            title: 'Дочерняя',
            stage: { name: 'Ожидает' },
            assignee: { displayName: 'Иванов' },
          },
        ],
        participants: [],
        spentMinutes: 90,
        createdAt: '2026-12-01T10:00:00.000Z',
      } as never,
      { id: U1 },
    );
    expect(text).toContain(`Родительская задача: №5 «Родитель» (id ${U2})`);
    expect(text).toContain(`[ ] Проверить чертёж (id ${U3})`);
    expect(text).toContain(`— №11 «Дочерняя», стадия «Ожидает», исполнитель Иванов (id ${U3})`);
  });

  it('tasks.time_summary строит запрос и форматирует топ задач по часам', () => {
    const req = tasksTimeSummaryTool.build!({
      from: '2026-12-01',
      to: '2026-12-31',
      limit: 10,
    });
    expect(req).toEqual({
      path: '/tasks/time-entries/summary',
      query: { from: '2026-12-01', to: '2026-12-31', limit: '10' },
    });
    const { text } = tasksTimeSummaryTool.project!(
      {
        userId: U1,
        from: '2026-12-01',
        to: '2026-12-31',
        totalMinutes: 195,
        totalEntries: 4,
        tasksCount: 1,
        byTask: [
          {
            taskId: U2,
            number: 77,
            title: 'Согласование КМ',
            projectId: U3,
            projectName: 'Объект А',
            minutes: 195,
            entriesCount: 4,
          },
        ],
      },
      { from: '2026-12-01', to: '2026-12-31', limit: 10 },
    );
    expect(text).toContain('всего 3 ч 15 мин (195 мин)');
    expect(text).toContain(
      `№77 «Согласование КМ», 3 ч 15 мин (195 мин, записей: 4), проект «Объект А», id ${U2}`,
    );
  });

  it('chat.messages выводит messageId и сводку реакций (#1855)', () => {
    const { text } = chatMessagesTool.project!(
      {
        items: [
          {
            id: U1,
            createdAt: '2026-12-30T10:00:00.000Z',
            author: { displayName: 'Иван' },
            text: 'Принято',
            attachments: [],
            reactions: [{ emoji: '👍', count: 3 }],
          },
        ],
        nextCursor: null,
      } as never,
      { conversationId: U2, limit: 20 },
    );
    expect(text).toContain(`[реакции: 👍×3]`);
    expect(text).toContain(`(messageId ${U1})`);
  });

  it('letters.transition передаёт form, override и использует regNumber в карточке (#1924 W2-06-1)', async () => {
    const req = lettersTransitionTool.build!({
      letterId: U1,
      transitionId: U2,
      form: {
        comment: 'В работу',
        fields: { resolution: 'Подготовить ответ', executorId: U3 },
      },
      override: true,
      reason: 'Срочно',
    });
    expect(req.body).toEqual({
      form: {
        comment: 'В работу',
        fields: { resolution: 'Подготовить ответ', executorId: U3 },
      },
      override: true,
      reason: 'Срочно',
    });

    const summary = await lettersTransitionTool.card!.summary({ letterId: U1, transitionId: U2 }, {
      read: async (path: string) =>
        path.endsWith('/transitions')
          ? [{ id: U2, name: 'На исполнение', toStageName: 'Расписывается' }]
          : { id: U1, subject: 'Письмо по смете', regNumber: 'Вх-42' },
    } as never);
    expect(summary).toContain('№Вх-42');
  });

  it('проекции выводят UUID для связных инструментов (#1924 W2-06-5)', () => {
    expect(
      lettersAttachmentsTool.project!(
        {
          attachments: [
            {
              id: U1,
              fileId: U2,
              name: 'Акт.pdf',
              mime: 'application/pdf',
              size: 2048,
              role: 'attachment',
            },
          ],
        } as never,
        { id: U3 },
      ).text,
    ).toContain(`attachmentId ${U1}, fileId ${U2}`);

    expect(
      counterpartiesListTool.project!(
        {
          items: [
            {
              id: U1,
              shortName: 'ООО Тест',
              unp: '123456789',
              lettersCount: 1,
              projectsCount: 2,
              contactsCount: 3,
              archivedAt: null,
            },
          ],
          nextCursor: null,
        } as never,
        { includeArchived: false, limit: 20 },
      ).text,
    ).toContain(`id ${U1}`);

    expect(
      dictionariesItemsTool.project!(
        {
          items: [{ id: U1, name: 'Подрядный', code: 'sub', sortOrder: 1, isActive: true }],
          nextCursor: null,
        } as never,
        { code: 'contract-kind', includeArchived: false, limit: 20 },
      ).text,
    ).toContain(`id ${U1}`);

    expect(
      projectsStructureTool.project!(
        {
          kinds: [{ id: U2, name: 'Раздел' }],
          nodes: [{ id: U1, parentId: null, kindId: U2, code: 'КР', name: 'Конструкции' }],
        } as never,
        { id: U3, limit: 20 },
      ).text,
    ).toContain(`[Раздел] КР Конструкции (id ${U1})`);
  });

  it('finalize сохраняет хвостовой cursor при обрезке слишком длинного списка (#1855)', () => {
    const bigRows = Array.from({ length: 20 }, (_, i) => `${i}: ${'А'.repeat(1000)}`);
    const raw = listBlock('Задачи', bigRows, { more: true, cursor: 'cursor_keep_me' });
    expect(raw.length).toBeGreaterThan(ASSISTANT_LIMITS.maxToolResultChars);
    const trimmed = finalize(raw);
    expect(trimmed.length).toBeLessThanOrEqual(ASSISTANT_LIMITS.maxToolResultChars);
    expect(trimmed).toContain('[сокращено по лимиту]');
    expect(trimmed).toContain('… есть следующая страница; cursor: cursor_keep_me');
  });
});
