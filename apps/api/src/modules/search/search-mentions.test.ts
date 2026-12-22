import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS, type AuthUser } from '@nodus/contracts';

import type { SearchSourceRegistry } from '../../core/ports/search-source.registry.js';
import type { SearchSourceRow } from '../../core/ports/search-source.port.js';
import { buildDocumentChunks } from './chunks/search-chunker.js';
import { hydrateSearchHits } from './search-hits-hydrator.helper.js';
import { SearchIndexRunner } from './search-index.handlers.js';
import { SearchIndexService } from './search-index.service.js';
import { SearchController } from './search.controller.js';
import type { SearchRepository, SearchResultRow } from './search.repository.js';
import { SearchService } from './search.service.js';
import { buildPrefixTsQuery } from './search-text.js';

const ACTOR: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'a@test.local',
  displayName: 'Алиса',
  permissions: [],
};
const PROJ_ID = '11111111-1111-4111-8111-111111111111';
const NODE_ID = '22222222-2222-4222-8222-222222222222';
const TASK_ID = '33333333-3333-4333-8333-333333333333';
const LETTER_ID = '44444444-4444-4444-8444-444444444444';

function makeResultRow(
  source_type: SearchResultRow['source_type'],
  source_id: string,
  payload: Record<string, unknown>,
): SearchResultRow {
  return {
    source_type,
    source_id,
    title: `Заголовок ${source_type}`,
    body: '',
    payload,
    source_created_at: new Date('2026-12-11T10:00:00.000Z'),
    author_id: ACTOR.id,
    participant_ids: [],
    score_int: 100000,
    exact_leg: true,
    fts_leg: false,
    trgm_leg: false,
    cp_leg: false,
    title_hit: false,
    body_hit: false,
    number_hit: false,
    recent_hit: false,
    body_headline: '',
  };
}

describe('Поиск для упоминаний: mentionSuggestions, project_node и чанки (#1395)', () => {
  it('SearchService.mentionSuggestions и SearchController группируют подсказки и гасят чужой projectId', async () => {
    const findMentionSuggestions = vi.fn(async () => [
      makeResultRow('task', TASK_ID, { number: 7, projectId: PROJ_ID, deadline: null }),
      makeResultRow('letter', LETTER_ID, {
        regNumber: 'Вх-1',
        counterpartyId: null,
        direction: 'incoming',
      }),
      makeResultRow('project', PROJ_ID, { code: '2053', status: 'active' }),
      makeResultRow('project_node', NODE_ID, {
        projectId: PROJ_ID,
        code: 'КР-1',
        kindName: 'Раздел',
        kindIcon: 'folder',
        kindColor: 'blue',
      }),
    ]);
    const repo = {
      findMentionSuggestions,
      sourceRefs: vi.fn(async () => []),
    } as unknown as SearchRepository;
    const visibility = {
      build: vi.fn(async () => ({
        enabledTypes: ['task', 'letter', 'project', 'project_node'],
        readableKbSpaces: [],
        visibleProjectIds: [PROJ_ID],
        sql: {} as never,
      })),
    };
    const service = new SearchService(
      repo,
      { record: vi.fn() } as never,
      visibility as never,
      {
        refsFor: vi.fn(async () => [{ id: PROJ_ID, name: 'ЖК Парк' }]),
        viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [PROJ_ID], hiddenProjectIds: [] })),
      } as never,
      { refs: vi.fn(async () => []), searchIds: vi.fn(async () => []) } as never,
      { findRefs: vi.fn(async () => []) } as never,
      { conversationRefs: vi.fn(async () => []) } as never,
      { spaceMeta: vi.fn(async () => new Map()) } as never,
    );
    const controller = new SearchController(service);

    const res = await controller.mentionSuggestions(ACTOR, { projectId: PROJ_ID });
    expect(findMentionSuggestions).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJ_ID }),
    );
    expect(res.groups.task).toHaveLength(1);
    expect(res.groups.letter).toHaveLength(1);
    expect(res.groups.project).toHaveLength(1);
    expect(res.groups.project_node[0]?.meta.projectName).toBe('ЖК Парк');

    // Чужой projectId сбрасывается в null (без оракула).
    await service.mentionSuggestions(ACTOR, '99999999-9999-4999-8999-999999999999');
    expect(findMentionSuggestions).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: null, onlyProject: false }),
    );

    // Строгий режим `onlyProject=true` пробрасывается для видимого проекта и возвращает пусто для скрытого.
    await controller.mentionSuggestions(ACTOR, { projectId: PROJ_ID, onlyProject: true });
    expect(findMentionSuggestions).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: PROJ_ID, onlyProject: true }),
    );
    const hiddenOnly = await service.mentionSuggestions(
      ACTOR,
      '99999999-9999-4999-8999-999999999999',
      true,
    );
    expect(hiddenOnly.groups).toEqual({ task: [], letter: [], project: [], project_node: [] });
  });

  it('SearchIndexService.indexNodesByProject и SearchIndexRunner обрабатывают события папок и архивации проекта', async () => {
    const loadByProject = vi.fn(async () => []);
    const registry = {
      get: vi.fn((type: string) => (type === 'project_node' ? { loadByProject } : undefined)),
    } as unknown as SearchSourceRegistry;
    const indexService = new SearchIndexService(
      { apply: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) } as never,
      registry,
      { setContext: vi.fn(), info: vi.fn() } as never,
    );
    await indexService.indexNodesByProject(PROJ_ID);
    expect(loadByProject).toHaveBeenCalledWith(PROJ_ID);

    const spyIndex = {
      indexIds: vi.fn(async () => undefined),
      indexNodesByProject: vi.fn(async () => undefined),
      reindexProjectVisibilityCascade: vi.fn(async () => undefined),
      removeIds: vi.fn(async () => undefined),
    } as unknown as SearchIndexService;
    const runner = new SearchIndexRunner(spyIndex);

    await runner.run({
      type: PROJECT_EVENTS.UPDATED,
      payload: { projectId: PROJ_ID, fields: ['status'], archived: true },
    } as never);
    expect(spyIndex.indexIds).toHaveBeenCalledWith('project', [PROJ_ID]);
    expect(spyIndex.indexNodesByProject).toHaveBeenCalledWith(PROJ_ID);

    // Смена видимости проекта (`open` ↔ `secret`) запускает полный каскад переиндексации (W11-01, #1709).
    await runner.run({
      type: PROJECT_EVENTS.UPDATED,
      payload: { projectId: PROJ_ID, fields: ['visibility'] },
    } as never);
    expect(spyIndex.reindexProjectVisibilityCascade).toHaveBeenCalledWith(PROJ_ID);

    await runner.run({
      type: PROJECT_EVENTS.NODE_CREATED,
      payload: { nodeId: NODE_ID, projectId: PROJ_ID },
    } as never);
    expect(spyIndex.indexIds).toHaveBeenCalledWith('project_node', [NODE_ID]);

    await runner.run({
      type: PROJECT_EVENTS.NODE_DELETED,
      payload: { nodeId: NODE_ID, projectId: PROJ_ID },
    } as never);
    expect(spyIndex.removeIds).toHaveBeenCalledWith('project_node', [NODE_ID]);
  });

  it('buildDocumentChunks строит шапку папки и hydrateSearchHits гидратирует message/kb_page/letter/project_node', async () => {
    const doc: SearchSourceRow = {
      type: 'project_node',
      id: NODE_ID,
      title: 'Конструктивные решения',
      body: 'Подробное описание раздела конструктивных решений',
      keywords: 'КР-01',
      projectId: PROJ_ID,
      conversationId: null,
      counterpartyId: null,
      authorId: null,
      participantIds: [],
      confidential: false,
      registered: true,
      aclKind: 'project',
      payload: { code: 'КР-01' },
      sourceCreatedAt: new Date('2026-12-11T10:00:00.000Z'),
      sourceUpdatedAt: new Date('2026-12-11T10:00:00.000Z'),
    };
    const chunks = buildDocumentChunks(doc);
    expect(chunks[0]?.contextPrefix).toContain('Папка КР-01');

    const hits = await hydrateSearchHits(
      {
        repo: {
          sourceRefs: vi.fn(async (type: string) =>
            type === 'task'
              ? [{ source_type: 'task', source_id: TASK_ID, payload: { number: 15 } }]
              : [{ source_type: 'letter', source_id: LETTER_ID, payload: { regNumber: 'Вх-5' } }],
          ),
        } as never,
        projects: { refsFor: vi.fn(async () => [{ id: PROJ_ID, name: 'ЖК Парк' }]) } as never,
        counterparties: { refs: vi.fn(async () => [{ id: 'cp-1', name: 'ООО Строй' }]) } as never,
        users: { findRefs: vi.fn(async () => [{ id: ACTOR.id, displayName: 'Алиса' }]) } as never,
        chat: {
          conversationRefs: vi.fn(async () => [
            { id: 'c-1', type: 'task', taskId: TASK_ID, letterId: null, title: null },
          ]),
        } as never,
        kb: {
          spaceMeta: vi.fn(
            async () =>
              new Map([
                ['sp-1', { id: 'sp-1', name: 'Регламенты', kind: 'corporate', projectId: null }],
              ]),
          ),
        } as never,
      },
      ACTOR,
      [
        makeResultRow('letter', LETTER_ID, {
          counterpartyId: 'cp-1',
          regNumber: 'Вх-5',
          direction: 'incoming',
        }),
        makeResultRow('message', '55555555-5555-4555-8555-555555555555', {
          conversationId: 'c-1',
          seq: 3,
        }),
        makeResultRow('kb_page', '66666666-6666-4666-8666-666666666666', {
          spaceId: 'sp-1',
          pathLabel: 'Стандарты',
        }),
        makeResultRow('project_node', NODE_ID, { projectId: PROJ_ID, code: 'КР-01' }),
      ],
      '',
    );
    expect(hits).toHaveLength(4);
    expect(hits[1]?.type === 'message' && hits[1].meta.taskNumber).toBe(15);
    expect(hits[2]?.type === 'kb_page' && hits[2].meta.spaceName).toBe('Регламенты');

    // Префиксный tsquery находит частичные шифры (`205` → `205:*`) и не ломает спец-операторы.
    expect(buildPrefixTsQuery('205')).toBe('205:*');
    expect(buildPrefixTsQuery('2053-АР')).toBe('2053:* & АР:*');
    expect(buildPrefixTsQuery('"точная фраза"')).toBeNull();
    expect(buildPrefixTsQuery('арматура -бетон')).toBeNull();
  });
});
