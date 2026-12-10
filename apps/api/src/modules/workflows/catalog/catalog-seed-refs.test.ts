import { describe, expect, it, vi } from 'vitest';
import { OUTGOING_FIELD_IDS } from '@nodus/contracts';

import type { CatalogProcessType } from './catalog-content.js';
import { CatalogPlaceholderError } from './catalog-refs.js';
import {
  buildRuntimeCatalogRefs,
  buildTypeConfigPatch,
  computeExcludedProjectTypeIds,
  ensureCatalogProcessTypes,
} from './catalog-seed-refs.js';

/** Базовое описание типа процесса каталога для модульных тестов `catalog-seed-refs`. */
function makeTypeDef(overrides: Partial<CatalogProcessType> = {}): CatalogProcessType {
  return {
    code: 'task.custom',
    name: 'Рабочая задача',
    category: 'task',
    icon: 'square-check',
    color: 'info',
    description: 'Описание',
    sortOrder: 0,
    ...overrides,
  };
}

describe('catalog-seed-refs (#665)', () => {
  it('computeExcludedProjectTypeIds и buildTypeConfigPatch вычисляют исключения и defaultTabs', () => {
    expect(computeExcludedProjectTypeIds(undefined, ['pt-1', 'pt-2'])).toEqual([]);
    expect(computeExcludedProjectTypeIds(['pt-1'], ['pt-1', 'pt-2', 'pt-3'])).toEqual([
      'pt-2',
      'pt-3',
    ]);

    expect(buildTypeConfigPatch(makeTypeDef(), ['pt-1'])).toBeUndefined();

    const patch = buildTypeConfigPatch(
      makeTypeDef({
        allowedProjectTypeIds: ['pt-2'],
        defaultTabs: ['overview', 'files'] as never,
      }),
      ['pt-1', 'pt-2'],
    );
    expect(patch).toEqual({
      excludedProjectTypeIds: ['pt-1'],
      defaultTabs: ['overview', 'files'],
    });
  });

  it('ensureCatalogProcessTypes создаёт типы, пропускает конфликт имени и привязывает поля для letter-outgoing', async () => {
    const ensureSeries = vi.fn(async () => ({ id: 'ser-1' }));
    const ensureType = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'type-outgoing' });
    const repo = { ensureSeries, ensureType };
    const logger = { warn: vi.fn() };
    const nodeKinds = { kindIdByName: vi.fn(async () => 'fk-1') };
    const customFields = {
      definitions: vi.fn(async () => [{ id: OUTGOING_FIELD_IDS.approvers }, { id: 'other-field' }]),
      ensureBindings: vi.fn(async () => undefined),
    };

    const entries = [
      {
        type: makeTypeDef({
          code: 'clash-type',
          name: 'Занятое имя',
          templates: [{ code: 'tpl', name: 'Шаблон' } as never],
        }),
      },
      {
        type: makeTypeDef({
          code: 'letter-outgoing',
          category: 'letter',
          direction: 'outgoing',
          numbering: { code: 'out', name: 'Исх', template: '{YYYY}-{NNNN}' } as never,
          folderKindName: 'Документация',
          allowedProjectTypeIds: ['pt-1'],
          withoutProject: false,
          defaultTabs: ['main'] as never,
        }),
      },
    ];

    const tx = {} as never;
    const typeIds = await ensureCatalogProcessTypes({
      tx,
      repo: repo as never,
      logger: logger as never,
      nodeKinds: nodeKinds as never,
      customFields: customFields as never,
      entries,
      liveProjectTypeIds: ['pt-1', 'pt-2'],
    });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect([...typeIds.entries()]).toEqual([['letter-outgoing', 'type-outgoing']]);
    expect(ensureType.mock.calls[1]![1]).toMatchObject({
      code: 'letter-outgoing',
      direction: 'outgoing',
      config: {
        creation: {
          excludedProjectTypeIds: ['pt-2'],
          folderKindId: 'fk-1',
          withoutProject: false,
        },
        defaultTabs: ['main'],
        numbering: { seriesId: 'ser-1' },
      },
    });
    expect(customFields.ensureBindings).toHaveBeenCalledWith(
      { kind: 'process_type', id: 'type-outgoing' },
      [OUTGOING_FIELD_IDS.approvers],
      tx,
    );
  });

  it('ensureCatalogProcessTypes не вызывает ensureBindings, если нужные поля отсутствуют', async () => {
    const repo = {
      ensureSeries: vi.fn(),
      ensureType: vi.fn(async () => ({ id: 'type-out' })),
    };
    const customFields = {
      definitions: vi.fn(async () => []),
      ensureBindings: vi.fn(),
    };

    await ensureCatalogProcessTypes({
      tx: {} as never,
      repo: repo as never,
      logger: { warn: vi.fn() } as never,
      nodeKinds: { kindIdByName: vi.fn() } as never,
      customFields: customFields as never,
      entries: [{ type: makeTypeDef({ code: 'letter-outgoing', category: 'letter' }) }],
      liveProjectTypeIds: [],
    });

    expect(customFields.ensureBindings).not.toHaveBeenCalled();
  });

  it('buildRuntimeCatalogRefs разрешает foreignTransition, foreignStage, foreignAction и dictItem', async () => {
    const repo = {
      findWorkflowIdByCode: vi
        .fn()
        .mockResolvedValueOnce('wf-foreign')
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce('wf-foreign')
        .mockResolvedValueOnce('wf-foreign')
        .mockResolvedValueOnce('wf-foreign'),
      findTransition: vi.fn(async () => ({ id: 'tr-1', archivedAt: null })),
      findStage: vi.fn(async () => ({ id: 'st-arch', archivedAt: new Date() })),
      findAction: vi.fn(async () => ({ id: 'act-1', archivedAt: null })),
    };
    const dictionaries = {
      activeItemByCode: vi
        .fn()
        .mockResolvedValueOnce({ id: 'dict-item-1' })
        .mockResolvedValueOnce(null),
    };

    const refs = buildRuntimeCatalogRefs({
      tx: {} as never,
      repo: repo as never,
      dictionaries: dictionaries as never,
      workflowCode: 'wf.self',
      stages: new Map(),
      transitions: new Map(),
      templates: new Map(),
      types: new Map(),
      fieldNumbers: new Map(),
    });

    await expect(refs.transition('wf.other', 'btn')).resolves.toBe('tr-1');
    await expect(refs.transition('wf.missing', 'btn')).rejects.toThrow(CatalogPlaceholderError);
    await expect(refs.stage('st', 'wf.other')).rejects.toThrow(CatalogPlaceholderError);
    await expect(refs.action!('wf.other', 'act')).resolves.toBe('act-1');
    await expect(refs.dictItem!('doc_kind', 'act')).resolves.toBe('dict-item-1');
    await expect(refs.dictItem!('doc_kind', 'missing')).rejects.toThrow(CatalogPlaceholderError);

    const refsNoDict = buildRuntimeCatalogRefs({
      tx: {} as never,
      repo: repo as never,
      workflowCode: 'wf.self',
      stages: new Map(),
      transitions: new Map(),
      templates: new Map(),
      types: new Map(),
      fieldNumbers: new Map(),
    });
    await expect(refsNoDict.dictItem!('doc_kind', 'act')).rejects.toThrow(CatalogPlaceholderError);
  });
});
