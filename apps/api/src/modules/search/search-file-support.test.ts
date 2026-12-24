import { describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS, type DomainEvent } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import type { KbSpaceSearchMeta } from '../../core/ports/kb-visibility.port.js';
import type { SearchSourceRow } from '../../core/ports/search-source.port.js';
import type { ChatConversationRef } from '../chat/membership-reader.port.js';
import {
  conversationLabel,
  fileContextLabel,
  stripHighlightedAuthorPrefix,
} from './search-hit-labels.helper.js';
import { toSearchHit } from './search-hit.mapper.js';
import {
  cleanupDocumentFilesOnRemoveTx,
  cleanupDocumentFilesOnSweep,
  findLinkedFileIdsByProjectSql,
  findLinkedFileIdsBySourceSql,
  syncSearchDocumentFilesTx,
} from './search-index-files.sql.js';
import { SearchIndexRunner } from './search-index.handlers.js';
import { SearchIndexService } from './search-index.service.js';
import {
  buildMentionSuggestionsSql,
  buildVisibleFileContextsSql,
  filterFileParentTypes,
} from './search-repository-queries.sql.js';

const FILE_ID_1 = '11111111-1111-4111-8111-111111111111';
const FILE_ID_2 = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const PROJ_ID = '44444444-4444-4444-8444-444444444444';
const CONV_ID = '55555555-5555-4555-8555-555555555555';
const SPACE_ID = '66666666-6666-4666-8666-666666666666';

describe('search-index-files.sql (#1833)', () => {
  it('синхронизирует, очищает и запрашивает связи search_document_files', async () => {
    const executeRaw = vi.fn(async () => 1);
    const queryRaw = vi.fn(async () => [{ file_id: FILE_ID_1 }]);
    const tx = { $executeRaw: executeRaw, $queryRaw: queryRaw } as never;

    await syncSearchDocumentFilesTx(tx, []);
    expect(executeRaw).not.toHaveBeenCalled();

    const docWithLinks = {
      type: 'task',
      id: DOC_ID,
      linkedFileIds: [FILE_ID_1, FILE_ID_1, FILE_ID_2],
    } as unknown as SearchSourceRow;
    await syncSearchDocumentFilesTx(tx, [docWithLinks]);
    expect(executeRaw).toHaveBeenCalledTimes(2);

    await syncSearchDocumentFilesTx(tx, [
      { type: 'task', id: DOC_ID, linkedFileIds: [] } as unknown as SearchSourceRow,
    ]);
    expect(executeRaw).toHaveBeenCalledTimes(3);

    await cleanupDocumentFilesOnRemoveTx(tx, 'file', FILE_ID_1);
    await cleanupDocumentFilesOnRemoveTx(tx, 'task', DOC_ID);
    await cleanupDocumentFilesOnSweep(tx, 'file');
    await cleanupDocumentFilesOnSweep(tx, 'letter');
    expect(executeRaw).toHaveBeenCalledTimes(7);

    expect(await findLinkedFileIdsByProjectSql(tx, PROJ_ID)).toEqual([FILE_ID_1]);
    expect(await findLinkedFileIdsBySourceSql(tx, 'task', DOC_ID)).toEqual([FILE_ID_1]);
  });
});

describe('search-hit-labels & file hit mapping (#1833)', () => {
  const ctx = {
    conversations: new Map<string, ChatConversationRef>([
      [
        CONV_ID,
        {
          id: CONV_ID,
          type: 'project_channel',
          title: 'Замечания Нодуса',
          taskId: null,
          letterId: null,
        },
      ],
      ['c-task', { id: 'c-task', type: 'task', taskId: DOC_ID, letterId: null, title: null }],
      ['c-letter', { id: 'c-letter', type: 'letter', taskId: null, letterId: DOC_ID, title: null }],
    ]),
    taskNumbers: new Map([[DOC_ID, 42]]),
    letterNumbers: new Map([[DOC_ID, 'Вх-2026/15']]),
    kbSpaces: new Map<string, KbSpaceSearchMeta>([
      [SPACE_ID, { id: SPACE_ID, name: 'Регламенты', kind: 'corporate', projectId: null }],
    ]),
  };

  it('формирует подписи для всех типов родителя файла и бесед', () => {
    expect(conversationLabel(undefined, ctx)).toBe('Сообщения');
    expect(conversationLabel(ctx.conversations.get('c-task'), ctx)).toContain('ПП-42');
    expect(conversationLabel(ctx.conversations.get('c-letter'), ctx)).toContain('Вх-2026/15');

    expect(
      fileContextLabel(
        {
          file_id: FILE_ID_1,
          source_type: 'letter',
          source_id: DOC_ID,
          title: 'Письмо',
          project_id: null,
          space_id: null,
          conversation_id: null,
          payload: { regNumber: 'Вх-99' },
        },
        ctx,
      ),
    ).toContain('Вх-99');

    expect(
      fileContextLabel(
        {
          file_id: FILE_ID_1,
          source_type: 'task',
          source_id: DOC_ID,
          title: 'Задача',
          project_id: PROJ_ID,
          space_id: null,
          conversation_id: null,
          payload: { number: 7 },
        },
        ctx,
      ),
    ).toContain('ПП-7');

    expect(
      fileContextLabel(
        {
          file_id: FILE_ID_1,
          source_type: 'message',
          source_id: DOC_ID,
          title: '',
          project_id: null,
          space_id: null,
          conversation_id: CONV_ID,
          payload: {},
        },
        ctx,
      ),
    ).toBe('Замечания Нодуса');

    expect(
      fileContextLabel(
        {
          file_id: FILE_ID_1,
          source_type: 'kb_page',
          source_id: DOC_ID,
          title: 'СНиП',
          project_id: null,
          space_id: SPACE_ID,
          conversation_id: null,
          payload: {},
        },
        ctx,
      ),
    ).toBe('Регламенты · СНиП');

    expect(stripHighlightedAuthorPrefix('\u0001Иван\u0002: текст', 'Иван')).toBe('текст');
    expect(stripHighlightedAuthorPrefix('\u0001Иван: текст\u0002', 'Иван')).toBe(
      '\u0001текст\u0002',
    );
  });

  it('мапит строку source_type=file в SearchFileHit с видимым контекстом', () => {
    const hit = toSearchHit(
      {
        source_type: 'file',
        source_id: FILE_ID_1,
        title: 'Сводка.pdf',
        body: 'Сводка',
        payload: { ext: 'pdf', mime: 'application/pdf', size: 2048 },
        source_created_at: new Date('2026-12-20T10:00:00Z'),
        author_id: null,
        participant_ids: [],
        score_int: 80000,
        exact_leg: true,
        fts_leg: true,
        trgm_leg: false,
        cp_leg: false,
        title_hit: true,
        body_hit: false,
        number_hit: false,
        recent_hit: true,
        body_headline: '[стр. 2] \u0001материалы\u0002',
      },
      {
        actorId: DOC_ID,
        query: 'материалы',
        projectNames: new Map([[PROJ_ID, 'Объект']]),
        counterpartyNames: new Map(),
        authorNames: new Map(),
        conversations: ctx.conversations,
        taskNumbers: ctx.taskNumbers,
        letterNumbers: ctx.letterNumbers,
        kbSpaces: ctx.kbSpaces,
        fileContexts: new Map([
          [
            FILE_ID_1,
            {
              file_id: FILE_ID_1,
              source_type: 'task',
              source_id: DOC_ID,
              title: 'Задача',
              project_id: PROJ_ID,
              space_id: null,
              conversation_id: null,
              payload: { number: 42 },
            },
          ],
        ]),
      },
    );
    expect(hit.type).toBe('file');
    if (hit.type === 'file') {
      expect(hit.meta).toMatchObject({
        ext: 'pdf',
        mime: 'application/pdf',
        size: 2048,
        contextType: 'task',
        contextId: DOC_ID,
        projectId: PROJ_ID,
        projectName: 'Объект',
      });
    }
  });
});

describe('search-repository-queries.sql (#1833)', () => {
  it('строит SQL для видимых контекстов файлов и подсказок упоминаний', () => {
    expect(filterFileParentTypes(['file', 'task', 'letter', 'employee'])).toEqual([
      'task',
      'letter',
    ]);
    const fileSql = buildVisibleFileContextsSql([FILE_ID_1], Prisma.sql`TRUE`, ['letter', 'task'], {
      projectId: PROJ_ID,
      excludeConfidential: true,
      secretProjectIds: [DOC_ID],
    });
    expect(fileSql.strings.join(' ')).toContain('search_document_files');
    expect(fileSql.strings.join(' ')).toContain('parent.confidential = false');

    const mentionSql = buildMentionSuggestionsSql({
      visibility: Prisma.sql`TRUE`,
      enabledTypes: ['task', 'project'],
      projectId: PROJ_ID,
      onlyProject: true,
    });
    expect(mentionSql.strings.join(' ')).toContain('ROW_NUMBER()');
  });
});

describe('FILE_EVENTS в SearchIndexRunner и каскады SearchIndexService (#1833)', () => {
  it('обрабатывает VERSION_CREATED, TRASHED, RESTORED, PURGED', async () => {
    const index = {
      indexIds: vi.fn(async () => {}),
      removeIds: vi.fn(async () => {}),
      removeByFileIds: vi.fn(async () => {}),
    };
    const runner = new SearchIndexRunner(index as never);
    const makeEvt = (
      type: string,
      payload: Record<string, unknown>,
    ): DomainEvent<Record<string, unknown>> =>
      ({
        id: DOC_ID,
        type,
        payload,
      }) as unknown as DomainEvent<Record<string, unknown>>;

    await runner.run(makeEvt(FILE_EVENTS.VERSION_CREATED, { fileId: FILE_ID_1 }));
    expect(index.indexIds).toHaveBeenCalledWith('file', [FILE_ID_1]);

    await runner.run(makeEvt(FILE_EVENTS.RESTORED, { fileIds: [FILE_ID_1] }));
    expect(index.indexIds).toHaveBeenCalledWith('file', [FILE_ID_1], { clearTombstones: true });

    await runner.run(makeEvt(FILE_EVENTS.TRASHED, { fileIds: [FILE_ID_1] }));
    expect(index.indexIds).toHaveBeenCalledWith('file', [FILE_ID_1]);

    await runner.run(makeEvt(FILE_EVENTS.PURGED, { fileIds: [FILE_ID_1] }));
    expect(index.removeIds).toHaveBeenCalledWith('file', [FILE_ID_1]);
  });

  it('reindexProjectVisibilityCascade и indexLinkedFilesForSource переиндексируют связанные файлы', async () => {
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
    expect(fileLoad).toHaveBeenCalledWith([FILE_ID_1]);

    await service.indexLinkedFilesForSource('letter', DOC_ID, [FILE_ID_1]);
    expect(fileLoad).toHaveBeenCalledWith([FILE_ID_2, FILE_ID_1]);
  });
});
