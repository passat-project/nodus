import { describe, expect, it, vi } from 'vitest';
import {
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  FILE_EVENTS,
  KB_EVENTS,
  PROJECT_EVENTS,
  SYSTEM_FIELD_IDS,
  TASK_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';

import { SearchIndexRunner } from './search-index.handlers.js';
import {
  SearchIndexDirectoryHandler,
  SearchIndexKbHandler,
  SearchIndexLetterHandler,
  SearchIndexMessageHandler,
  SearchIndexProjectHandler,
  SearchIndexTaskHandler,
} from './search-index.subscribers.js';

/**
 * Инкрементальная индексация из outbox (#952): подписки `eventTypes` на
 * группах событий и разводка runner'а по типу источника. Ошибка в ключе
 * payload здесь молча оставляла бы проекцию устаревшей — цены теста нет
 * (code-reviewer #952).
 */
const event = (type: string, payload: Record<string, unknown>) =>
  ({ type, payload }) as unknown as DomainEvent<Record<string, unknown>>;

const runnerWith = () => {
  const index = {
    indexIds: vi.fn().mockResolvedValue(undefined),
    indexMessageEvent: vi.fn().mockResolvedValue(undefined),
    removeIds: vi.fn().mockResolvedValue(undefined),
    removeByFileIds: vi.fn().mockResolvedValue(undefined),
    indexByFile: vi.fn().mockResolvedValue(undefined),
    indexByDepartment: vi.fn().mockResolvedValue(undefined),
    indexByPosition: vi.fn().mockResolvedValue(undefined),
    indexBySpace: vi.fn().mockResolvedValue(undefined),
    removeBySpace: vi.fn().mockResolvedValue(undefined),
    indexMessagesByLetter: vi.fn().mockResolvedValue(undefined),
    indexMessagesByTask: vi.fn().mockResolvedValue(undefined),
    indexByProject: vi.fn().mockResolvedValue(undefined),
    indexNodesByProject: vi.fn().mockResolvedValue(undefined),
    reindexProjectVisibilityCascade: vi.fn().mockResolvedValue(undefined),
  };
  return { index, runner: new SearchIndexRunner(index as never) };
};

describe('обработчики outbox → проекция поиска (#952)', () => {
  it('подписки групп событий: каждая группа покрывает свои типы', () => {
    expect(SearchIndexTaskHandler.eventTypes).toEqual([
      TASK_EVENTS.CREATED,
      TASK_EVENTS.ASSIGNED,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      TASK_EVENTS.STAGE_CHANGED,
      TASK_EVENTS.STATUS_CHANGED,
      TASK_EVENTS.TYPE_CHANGED,
      TASK_EVENTS.UPDATED,
      TASK_EVENTS.DELETED,
      TASK_EVENTS.ATTACHMENT_ADDED,
      TASK_EVENTS.ATTACHMENT_REMOVED,
      TASK_EVENTS.ATTACHMENT_UPDATED,
    ]);
    expect(SearchIndexMessageHandler.eventTypes).toContain(CHAT_EVENTS.MESSAGE_SENT);
    expect(SearchIndexMessageHandler.eventTypes).toContain(CHAT_EVENTS.POLL_EDITED);
    expect(SearchIndexLetterHandler.eventTypes).toContain(
      CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
    );
    expect(SearchIndexProjectHandler.eventTypes).toContain(PROJECT_EVENTS.UPDATED);
    expect(SearchIndexDirectoryHandler.eventTypes).toContain(DIRECTORY_EVENTS.USER_DEACTIVATED);
    expect(SearchIndexDirectoryHandler.eventTypes).toContain(DIRECTORY_EVENTS.DEPARTMENT_DELETED);
  });

  it('handler делегирует событие в runner', async () => {
    const { index } = runnerWith();
    const handler = new SearchIndexTaskHandler(new SearchIndexRunner(index as never));
    await handler.handle(event(TASK_EVENTS.UPDATED, { taskId: 'task-1' }));
    expect(index.indexIds).toHaveBeenCalledWith('task', ['task-1']);
  });

  it('task/message/letter/project/user — точечная индексация по id', async () => {
    const { index, runner } = runnerWith();
    await runner.run(event(TASK_EVENTS.ASSIGNED, { taskId: 't1' }));
    await runner.run(event(CHAT_EVENTS.MESSAGE_EDITED, { messageId: 'm1' }));
    await runner.run(event(CHAT_EVENTS.POLL_EDITED, { messageId: 'm2' }));
    await runner.run(event(CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED, { letterId: 'l1' }));
    await runner.run(event(PROJECT_EVENTS.UPDATED, { projectId: 'p1' }));
    await runner.run(event(DIRECTORY_EVENTS.USER_DEACTIVATED, { userId: 'u1' }));
    expect(index.indexIds.mock.calls).toEqual([
      ['task', ['t1']],
      ['letter', ['l1']],
      ['project', ['p1']],
      ['employee', ['u1']],
    ]);
    expect(index.indexMessageEvent.mock.calls).toEqual([
      ['m1', 'edited', { conversationId: null, threadRootId: null }],
      ['m2', 'edited', { conversationId: null, threadRootId: null }],
    ]);
  });

  it('удаление подразделения переиндексирует прямых сотрудников по userIds', async () => {
    const { index, runner } = runnerWith();
    await runner.run(event(DIRECTORY_EVENTS.DEPARTMENT_DELETED, { userIds: ['u1', 42, 'u2'] }));
    await runner.run(event(DIRECTORY_EVENTS.DEPARTMENT_DELETED, {}));
    expect(index.indexIds.mock.calls).toEqual([['employee', ['u1', 'u2']]]);
  });

  it('оргструктура: отдел/должность/держатели, пустые payload — без вызовов', async () => {
    const { index, runner } = runnerWith();
    await runner.run(event(DIRECTORY_EVENTS.DEPARTMENT_ARCHIVED, { departmentId: 'd1' }));
    await runner.run(event(DIRECTORY_EVENTS.POSITION_DELETED, { positionId: 'pos1' }));
    await runner.run(
      event(DIRECTORY_EVENTS.POSITION_UPDATED, {
        positionId: 'pos2',
        targetId: 'pos3',
        changedFields: ['holders'],
        userIds: ['u1', 42],
      }),
    );
    await runner.run(event(TASK_EVENTS.UPDATED, {}));
    await runner.run(event('unknown.event', { taskId: 't1' }));
    expect(index.indexByDepartment.mock.calls).toEqual([['d1']]);
    expect(index.indexByPosition.mock.calls).toEqual([['pos1'], ['pos3'], ['pos2']]);
    expect(index.indexIds.mock.calls).toEqual([['employee', ['u1']]]);
  });

  it('база знаний (#1208): события страниц (affectedPageIds), удаление и архивация БЗ', async () => {
    expect(SearchIndexKbHandler.eventTypes).toContain(KB_EVENTS.PAGE_MOVED);
    expect(SearchIndexKbHandler.eventTypes).toContain(KB_EVENTS.SPACE_ARCHIVED);
    const { index, runner } = runnerWith();
    await runner.run(event(KB_EVENTS.PAGE_MOVED, { pageId: 'p1', affectedPageIds: ['p1', 'p2'] }));
    await runner.run(event(KB_EVENTS.PAGE_DELETED, { pageId: 'p3' }));
    await runner.run(event(KB_EVENTS.SPACE_ARCHIVED, { spaceId: 's1' }));
    await runner.run(event(KB_EVENTS.SPACE_RESTORED, { spaceId: 's1' }));

    expect(index.indexIds).toHaveBeenCalledWith('kb_page', ['p1', 'p2'], { clearTombstones: true });
    expect(index.removeIds).toHaveBeenCalledWith('kb_page', ['p3']);
    expect(index.removeBySpace).toHaveBeenCalledWith('s1');
    expect(index.indexBySpace).toHaveBeenCalledWith('s1', { clearTombstones: true });
  });

  it('chat.voice_transcribed (#1241): переиндексирует сообщение только при ready', async () => {
    expect(SearchIndexMessageHandler.eventTypes).toContain(CHAT_EVENTS.VOICE_TRANSCRIBED);
    const { index, runner } = runnerWith();
    await runner.run(
      event(CHAT_EVENTS.VOICE_TRANSCRIBED, { messageId: 'm-1', transcriptStatus: 'pending' }),
    );
    await runner.run(
      event(CHAT_EVENTS.VOICE_TRANSCRIBED, { messageId: 'm-1', transcriptStatus: 'failed' }),
    );
    await runner.run(
      event(CHAT_EVENTS.VOICE_TRANSCRIBED, { messageId: 'm-1', transcriptStatus: 'ready' }),
    );
    expect(index.indexMessageEvent.mock.calls).toEqual([
      ['m-1', 'edited', { conversationId: null }],
    ]);
  });

  it('смена конфиденциальности или удаление письма переиндексирует беседу и удаляет чанки по fileIds (ADR-0050, #1250, #1251)', async () => {
    const { index, runner } = runnerWith();
    await runner.run(event(CORRESPONDENCE_EVENTS.LETTER_UPDATED, { letterId: 'l-open' }));
    // Правка темы при наличии `changes` без `confidential` не должна запускать бэкфилл беседы (#1269).
    await runner.run(
      event(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'l-subject-only',
        confidential: false,
        changes: [{ field: 'subject', from: 'A', to: 'B' }],
      }),
    );
    expect(index.indexMessagesByLetter).not.toHaveBeenCalled();
    expect(index.removeByFileIds).not.toHaveBeenCalled();

    await runner.run(
      event(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'l-sec',
        confidential: true,
        fileIds: ['f-1', 'f-2'],
      }),
    );
    await runner.run(
      event(CORRESPONDENCE_EVENTS.LETTER_DELETED, { letterId: 'l-del', fileIds: ['f-3'] }),
    );
    expect(index.indexMessagesByLetter.mock.calls).toEqual([['l-sec'], ['l-del']]);
    expect(index.removeByFileIds.mock.calls).toEqual([[['f-1', 'f-2']], [['f-3']]]);
  });

  it('смена конфиденциальности (вкл./выкл.) или удаление задачи переиндексирует беседу, а file.text_purged чистит чанки и переиндексирует по fileIds (#1251, #1264)', async () => {
    const { index, runner } = runnerWith();
    await runner.run(event(TASK_EVENTS.UPDATED, { taskId: 't-1', fields: ['title'] }));
    expect(index.indexMessagesByTask).not.toHaveBeenCalled();

    await runner.run(event(TASK_EVENTS.UPDATED, { taskId: 't-2', fields: ['confidential'] }));
    await runner.run(event(TASK_EVENTS.UPDATED, { taskId: 't-open', confidential: false }));
    await runner.run(event(TASK_EVENTS.DELETED, { taskId: 't-3' }));
    expect(index.indexMessagesByTask.mock.calls).toEqual([['t-2'], ['t-open'], ['t-3']]);

    expect(SearchIndexLetterHandler.eventTypes).toContain(FILE_EVENTS.TEXT_PURGED);
    await runner.run(event(FILE_EVENTS.TEXT_PURGED, { fileIds: ['f-a', 'f-b'] }));
    expect(index.removeByFileIds).toHaveBeenCalledWith(['f-a', 'f-b']);
    expect(index.indexByFile.mock.calls).toEqual([['f-a'], ['f-b']]);
  });

  it('смена системного атрибута «Шифр» проекта каскадно переиндексирует задачи проекта (#1774)', async () => {
    const { index, runner } = runnerWith();
    await runner.run(
      event(PROJECT_EVENTS.UPDATED, {
        projectId: 'p-1',
        fields: [`cf.${SYSTEM_FIELD_IDS.projectCode}`],
      }),
    );
    expect(index.indexIds).toHaveBeenCalledWith('project', ['p-1']);
    expect(index.indexByProject).toHaveBeenCalledWith('task', 'p-1', { syncLinkedFiles: false });

    index.indexByProject.mockClear();
    await runner.run(event(PROJECT_EVENTS.UPDATED, { projectId: 'p-2', fields: ['name'] }));
    expect(index.indexByProject).not.toHaveBeenCalled();

    // При смене visibility каскад уже покрывает задачи — отдельный indexByProject('task') не дублируется.
    await runner.run(
      event(PROJECT_EVENTS.UPDATED, {
        projectId: 'p-3',
        fields: ['visibility', `cf.${SYSTEM_FIELD_IDS.projectCode}`],
      }),
    );
    expect(index.reindexProjectVisibilityCascade).toHaveBeenCalledWith('p-3');
    expect(index.indexByProject).not.toHaveBeenCalled();
  });
});
