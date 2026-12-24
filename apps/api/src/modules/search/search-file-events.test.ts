import { describe, expect, it, vi } from 'vitest';
import {
  CHAT_EVENTS,
  FILE_EVENTS,
  KB_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';

import { SearchIndexRunner } from './search-index.handlers.js';
import { SearchIndexService } from './search-index.service.js';

const FILE_ID_1 = '11111111-1111-4111-8111-111111111111';
const FILE_ID_2 = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const PROJ_ID = '44444444-4444-4444-8444-444444444444';
const CONV_ID = '55555555-5555-4555-8555-555555555555';
const SPACE_ID = '66666666-6666-4666-8666-666666666666';

describe('FILE_EVENTS, TASK_EVENTS вложений и каскады удаления (#1833)', () => {
  it('обрабатывает FILE_EVENTS, TASK_EVENTS.ATTACHMENT_* и собирает linkedBefore ДО удаления родителя', async () => {
    const order: string[] = [];
    const index = {
      indexIds: vi.fn(async (type: string) => {
        order.push(`index:${type}`);
      }),
      removeIds: vi.fn(async (type: string) => {
        order.push(`remove:${type}`);
      }),
      removeBySpace: vi.fn(async () => {
        order.push('removeBySpace');
      }),
      indexMessagesByTask: vi.fn(async () => {}),
      indexLinkedFilesForSource: vi.fn(async () => {}),
    };
    const repository = {
      findLinkedFileIdsBySource: vi.fn(async () => {
        order.push('findLinkedBySource');
        return [FILE_ID_1];
      }),
      findLinkedFileIdsByConversation: vi.fn(async () => [FILE_ID_2]),
      findLinkedFileIdsBySpace: vi.fn(async () => [FILE_ID_1]),
      removeByConversation: vi.fn(async () => 1),
      deleteDocumentFilesByFileIds: vi.fn(async () => {}),
    };
    const runner = new SearchIndexRunner(index as never, repository as never);
    const evt = (type: string, payload: Record<string, unknown>) =>
      ({ id: DOC_ID, type, payload }) as unknown as DomainEvent<Record<string, unknown>>;

    await runner.run(evt(FILE_EVENTS.VERSION_CREATED, { fileId: FILE_ID_1 }));
    await runner.run(evt(FILE_EVENTS.RESTORED, { fileIds: [FILE_ID_1] }));
    await runner.run(evt(FILE_EVENTS.TRASHED, { fileIds: [FILE_ID_1] }));
    await runner.run(evt(FILE_EVENTS.PURGED, { fileIds: [FILE_ID_1] }));
    expect(repository.deleteDocumentFilesByFileIds).toHaveBeenCalledWith([FILE_ID_1]);

    await runner.run(evt(TASK_EVENTS.ATTACHMENT_ADDED, { taskId: DOC_ID }));
    await runner.run(evt(TASK_EVENTS.ATTACHMENT_REMOVED, { taskId: DOC_ID, fileId: FILE_ID_2 }));
    expect(index.indexIds).toHaveBeenCalledWith('file', [FILE_ID_2]);

    order.length = 0;
    await runner.run(evt(TASK_EVENTS.DELETED, { taskId: DOC_ID }));
    expect(order[0]).toBe('findLinkedBySource');
    expect(order[1]).toBe('index:task');
    expect(index.indexLinkedFilesForSource).toHaveBeenCalledWith('task', DOC_ID, [FILE_ID_1]);

    await runner.run(evt(CHAT_EVENTS.CONVERSATION_DELETED, { conversationId: CONV_ID }));
    expect(index.indexIds).toHaveBeenCalledWith('file', [FILE_ID_2]);

    await runner.run(evt(KB_EVENTS.SPACE_ARCHIVED, { spaceId: SPACE_ID }));
    expect(index.indexIds).toHaveBeenCalledWith('file', [FILE_ID_1]);
  });

  it('reindexProjectVisibilityCascade переиндексирует файлы проекта ровно один раз батчами', async () => {
    const apply = vi.fn(async () => {});
    const repo = {
      apply,
      findLinkedFileIdsByProject: vi.fn(async () => [FILE_ID_1]),
      findLinkedFileIdsBySource: vi.fn(async () => [FILE_ID_2]),
    };
    const fileLoad = vi.fn(async () => []);
    const registry = {
      get: vi.fn((type: string) =>
        type === 'file' ? { searchSourceType: 'file', load: fileLoad, scan: vi.fn() } : null,
      ),
      all: vi.fn(() => []),
    };
    const service = new SearchIndexService(
      repo as never,
      registry as never,
      { setContext: vi.fn(), info: vi.fn() } as never,
    );

    await service.reindexProjectVisibilityCascade(PROJ_ID);
    expect(fileLoad).toHaveBeenCalledTimes(1);
    expect(fileLoad).toHaveBeenCalledWith([FILE_ID_1]);

    await service.indexLinkedFilesForSource('letter', DOC_ID, [FILE_ID_1]);
    expect(fileLoad).toHaveBeenCalledWith([FILE_ID_2, FILE_ID_1]);
  });
});
