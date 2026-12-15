import { describe, expect, it, vi } from 'vitest';
import {
  CSV_EXPORT,
  Permission,
  VIEWS_EVENTS,
  type AuthUser,
  type CreateListExportBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { SavedViewAccessDeps } from './saved-views-access.helper.js';
import {
  creatableSavedViewTypeDefaults,
  emitCompanyFiltersChanged,
  listSavedViewCatalog,
  listSavedViewsForWorkspace,
  validateSavedViewScope,
} from './saved-views-catalog.helper.js';
import {
  buildExportCsvBuffer,
  exportFileName,
  isExportEntityEnabled,
  resolveExportActorTokens,
} from './list-export.helper.js';
import type {
  ListExportQuery,
  ListExportRow,
  ListExportSource,
} from './list-export-source.port.js';
import type { SavedViewRow } from './saved-views.repository.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const PROJ_1 = '00000000-0000-4000-8000-000000000010';
const TYPE_1 = '00000000-0000-4000-8000-000000000020';
const TYPE_ARCH = '00000000-0000-4000-8000-000000000021';
const TYPE_PROJ = '00000000-0000-4000-8000-000000000022';
const REG_1 = '00000000-0000-4000-8000-000000000030';
const CF_1 = '00000000-0000-4000-8000-000000000040';
const CF_DEL = '00000000-0000-4000-8000-000000000041';
const IND_1 = '00000000-0000-4000-8000-000000000050';

const user = { id: U1, permissions: [] } as unknown as AuthUser;
const admin = { id: U1, permissions: [Permission.WORKFLOW_MANAGE] } as unknown as AuthUser;

/** Создаёт минимальную фикстуру строки `saved_views`. */
function makeRow(overrides: Partial<SavedViewRow> = {}): SavedViewRow {
  return {
    id: '00000000-0000-4000-8000-000000000100',
    name: 'Фильтр',
    entity: 'task',
    level: 'personal',
    scopeKind: 'journal',
    scopeJson: { kind: 'journal' },
    configJson: {},
    ownerId: U1,
    projectId: null,
    typeId: null,
    registryId: null,
    viewKey: null,
    createdBy: U1,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    ...overrides,
  };
}

describe('saved-views-catalog.helper (#1319)', () => {
  it('listSavedViewCatalog фильтрует сущности карточек, архивные/скрытые типы и проектные типы', async () => {
    const repo = {
      personalOf: vi.fn(async () => [
        makeRow({ id: 'p-task', entity: 'task' }),
        makeRow({ id: 'p-proj', entity: 'project' }),
      ]),
      allTypeDefaults: vi.fn(async () => [
        makeRow({
          id: 'td-vis',
          level: 'type_default',
          scopeKind: 'type_default',
          entity: 'task',
          typeId: TYPE_1,
        }),
        makeRow({
          id: 'td-arch',
          level: 'type_default',
          scopeKind: 'type_default',
          entity: 'task',
          typeId: TYPE_ARCH,
        }),
        makeRow({
          id: 'td-pt',
          level: 'type_default',
          scopeKind: 'type_default',
          entity: 'folder',
          typeId: TYPE_PROJ,
        }),
        makeRow({
          id: 'td-skip',
          level: 'type_default',
          scopeKind: 'type_default',
          entity: 'letter',
          typeId: TYPE_1,
        }),
      ]),
    };
    const catalog = {
      typeById: vi.fn(async (id: string) =>
        id === TYPE_1
          ? { id, archivedAt: null }
          : id === TYPE_ARCH
            ? { id, archivedAt: new Date() }
            : null,
      ),
      isTypeVisibleFor: vi.fn(async () => false),
    };
    const projects = {
      isProjectTypeActive: vi.fn(async (id: string) => id === TYPE_PROJ),
    };

    const forUser = await listSavedViewCatalog(
      repo as never,
      catalog as never,
      projects as never,
      user,
    );
    expect(forUser.map((v) => v.id)).toEqual(['td-pt', 'p-task']);

    const forAdmin = await listSavedViewCatalog(
      repo as never,
      catalog as never,
      projects as never,
      admin,
      'task',
    );
    expect(forAdmin.map((v) => v.id)).toEqual(['td-vis', 'p-task']);
  });

  it('creatableSavedViewTypeDefaults фильтрует withoutProject и excludedProjectTypeIds', async () => {
    const repo = {
      allTypeDefaults: vi.fn(async () => [
        makeRow({ id: 'td-ok', typeId: TYPE_1 }),
        makeRow({ id: 'td-no-proj', typeId: 't-no-proj' }),
        makeRow({ id: 'td-excl', typeId: 't-excl' }),
        makeRow({ id: 'td-null', typeId: null }),
      ]),
    };
    const catalog = {
      typeById: vi.fn(async (id: string) => {
        if (id === TYPE_1) {
          return {
            id,
            archivedAt: null,
            config: {
              creation: { excludedProjectTypeIds: [], folderKindId: null, withoutProject: false },
            },
          };
        }
        if (id === 't-no-proj') return { id, archivedAt: null, config: {} };
        return {
          id,
          archivedAt: null,
          config: {
            creation: {
              excludedProjectTypeIds: [TYPE_PROJ],
              folderKindId: null,
              withoutProject: false,
            },
          },
        };
      }),
      isTypeVisibleFor: vi.fn(async () => true),
    };
    const projects = { projectTypeOf: vi.fn(async () => ({ id: TYPE_PROJ })) };

    const res = await creatableSavedViewTypeDefaults(
      repo as never,
      catalog as never,
      projects as never,
      PROJ_1,
      U1,
    );
    expect(res.map((r) => r.id)).toEqual(['td-ok']);
  });

  it('listSavedViewsForWorkspace объединяет и сортирует company < project < personal, и валидирует доступ', async () => {
    const deps: SavedViewAccessDeps = {
      repo: {
        journalForWorkspace: vi.fn(async () => [
          makeRow({ id: 'pers', level: 'personal', createdAt: new Date('2026-12-02T00:00:00Z') }),
          makeRow({ id: 'comp', level: 'company', createdAt: new Date('2026-12-03T00:00:00Z') }),
        ]),
        projectOf: vi.fn(async () => [
          makeRow({
            id: 'proj',
            level: 'project',
            scopeKind: 'project',
            projectId: PROJ_1,
            createdAt: new Date('2026-12-04T00:00:00Z'),
          }),
        ]),
        personalInProject: vi.fn(async () => [
          makeRow({ id: 'pers', level: 'personal', createdAt: new Date('2026-12-02T00:00:00Z') }),
        ]),
        personalInRegistry: vi.fn(async () => [
          makeRow({
            id: 'reg-p',
            level: 'personal',
            scopeKind: 'registry',
            registryId: REG_1,
            entity: 'task',
            createdAt: new Date('2026-12-05T00:00:00Z'),
          }),
        ]),
      } as never,
      projects: {
        rolesIn: vi.fn(async () => ({ [PROJ_1]: ['member'] })),
        freshViewScopeFor: vi.fn(async () => ({ visibleProjectIds: [PROJ_1] })),
      } as never,
      catalog: {} as never,
      registries: { canViewRegistry: vi.fn(async () => true) } as never,
    };

    const res = await listSavedViewsForWorkspace(deps, user, {
      entity: 'task',
      viewKey: 'tasks.list',
      projectId: PROJ_1,
      registryId: REG_1,
    });
    expect(res.map((r) => r.id)).toEqual(['comp', 'proj', 'pers', 'reg-p']);

    await expect(
      listSavedViewsForWorkspace(deps, user, {
        entity: 'task',
        viewKey: 'tasks.list',
        projectId: '00000000-0000-4000-8000-000000000999',
      }),
    ).rejects.toThrowError(DomainException);
    await expect(
      listSavedViewsForWorkspace({ ...deps, registries: undefined }, user, {
        entity: 'task',
        viewKey: 'tasks.list',
        registryId: REG_1,
      }),
    ).rejects.toThrowError(DomainException);
  });

  it('validateSavedViewScope и emitCompanyFiltersChanged проверяют рамку и публикацию события', async () => {
    expect(() => validateSavedViewScope(makeRow({ entity: 'letter' }), 'v1', 'task')).toThrowError(
      DomainException,
    );
    expect(() =>
      validateSavedViewScope(makeRow({ scopeKind: 'project', projectId: PROJ_1 }), 'v1', 'task', {
        projectId: 'other-proj',
      }),
    ).toThrowError(DomainException);
    expect(() =>
      validateSavedViewScope(makeRow({ scopeKind: 'registry', registryId: REG_1 }), 'v1', 'task', {
        registryId: 'other-reg',
      }),
    ).toThrowError(DomainException);
    expect(() =>
      validateSavedViewScope(makeRow({ scopeKind: 'project', projectId: PROJ_1 }), 'v1', 'task', {
        projectId: PROJ_1,
      }),
    ).not.toThrow();

    const emit = vi.fn(async () => undefined);
    await emitCompanyFiltersChanged(undefined, undefined, 'tasks.list', 'task', U1);
    await emitCompanyFiltersChanged({ emit } as never, {} as never, 'tasks.list', 'task', U1);
    expect(emit).toHaveBeenCalledWith(
      expect.anything(),
      VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
      { viewKey: 'tasks.list', entity: 'task', kind: 'filter' },
      { actorId: U1 },
    );
  });
});

describe('list-export.helper (#1319)', () => {
  it('exportFileName, isExportEntityEnabled и resolveExportActorTokens покрывают все ветки', async () => {
    expect(exportFileName('task')).toMatch(/^Выгрузка \(Задачи\) \d{4}-\d{2}-\d{2}\.csv$/);
    expect(exportFileName('custom_unknown')).toMatch(/^Выгрузка \(custom_unknown\)/);

    const flags = { isEnabled: vi.fn(async (mod: string) => mod !== 'registries') };
    expect(await isExportEntityEnabled(undefined, 'task')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'project')).toBe(false);
    expect(await isExportEntityEnabled(flags as never, 'task')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'letter')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'folder')).toBe(true);
    expect(await isExportEntityEnabled(flags as never, 'registry_row')).toBe(false);

    const resolver = {
      resolveTokens: vi.fn(async () => ({ userIdsByToken: new Map(), deptIdsByToken: new Map() })),
    };
    expect(await resolveExportActorTokens(user, [], resolver as never)).toBeUndefined();
    await resolveExportActorTokens(
      user,
      [
        {
          kind: 'group',
          logic: 'and',
          items: [{ kind: 'rule', field: 'assignee', op: 'eq', value: { kind: 'me' } }],
        },
      ],
      resolver as never,
    );
    expect(resolver.resolveTokens).toHaveBeenCalledTimes(1);
  });

  it('buildExportCsvBuffer собирает заголовки, дедуплицирует колонки и пишет батчами по 500 строк', async () => {
    const columns: CreateListExportBody['columns'] = [
      { field: 'title' },
      { field: 'title' },
      { field: `cf.${CF_1}` },
      { field: `cf.${CF_DEL}` },
      { field: `ind.${IND_1}` },
    ];
    const source: ListExportSource = {
      supports: () => true,
      count: async () => 502,
      columnLabels: async () => new Map([[`ind.${IND_1}`, 'Сумма по папке']]),
      async *rows(): AsyncGenerator<ListExportRow> {
        for (let i = 0; i < 502; i++) {
          yield {
            id: `r-${i}`,
            values: {
              title: `Задача ${i}`,
              [`cf.${CF_1}`]: i,
              [`cf.${CF_DEL}`]: null,
              [`ind.${IND_1}`]: 10,
            },
          };
        }
      },
    };
    const customFields = { definitions: vi.fn(async () => [{ id: CF_1, name: 'Шифр' }]) };
    const query = {
      entity: 'task',
      scope: { kind: 'journal' },
      filter: [],
      sort: [],
    } as ListExportQuery;

    const { buffer, rowCount } = await buildExportCsvBuffer(
      user,
      query,
      columns,
      source,
      customFields as never,
    );
    const text = buffer.toString('utf8');
    expect(rowCount).toBe(502);
    expect(text.startsWith(CSV_EXPORT.bom)).toBe(true);
    expect(text).toContain('Шифр');
    expect(text).toContain('Сумма по папке');
    expect(text).toContain('Задача 501');
  });
});
