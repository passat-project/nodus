import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  SystemRole,
  VIEWS_EVENTS,
  type AuthUser,
  type CreateSavedViewBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { ListExportService } from './list-export.service.js';
import { SavedViewsService } from './saved-views.service.js';

const U_ADMIN = '00000000-0000-4000-8000-000000000001';
const U_USER = '00000000-0000-4000-8000-000000000002';
const VIEW_1 = '00000000-0000-4000-8000-000000000010';

const adminUser = { id: U_ADMIN, permissions: [] } as unknown as AuthUser;
const regularUser = { id: U_USER, permissions: [] } as unknown as AuthUser;

function makeService(adminIds: string[] = [U_ADMIN]) {
  const rows = new Map<string, Record<string, unknown>>();
  const repo = {
    create: vi.fn(async (body: CreateSavedViewBody, level: string, actorId: string) => {
      const row = {
        id: VIEW_1,
        name: body.name,
        entity: body.entity,
        level,
        scopeKind: body.scope.kind,
        scopeJson: body.scope,
        configJson: {
          filter: body.filter,
          filterTree: body.filterTree ?? null,
          includeColumns: body.includeColumns,
          sort: body.sort,
          group: body.group ?? null,
          totals: body.totals,
          columns: body.columns,
        },
        ownerId: level === 'personal' ? actorId : null,
        projectId: null,
        typeId: null,
        registryId: null,
        viewKey: body.scope.kind === 'journal' ? (body.scope.viewKey ?? null) : null,
        createdBy: actorId,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.set(VIEW_1, row);
      return row;
    }),
    findById: vi.fn(async (id: string) => rows.get(id) ?? null),
    update: vi.fn(
      async (
        id: string,
        cur: Record<string, unknown>,
        _p: unknown,
        nextLevel?: { level: string; ownerId: string | null },
      ) => {
        const updated = { ...cur, ...(nextLevel ?? {}) };
        rows.set(id, updated);
        return updated;
      },
    ),
    remove: vi.fn(async (id: string) => {
      rows.delete(id);
    }),
    personalOf: vi.fn(async () => []),
    companyOf: vi.fn(async () => []),
    allTypeDefaults: vi.fn(async () => []),
  };
  const roles = {
    effectiveRoles: vi.fn(async (uid: string) =>
      adminIds.includes(uid)
        ? [{ id: 'r-admin', code: SystemRole.ADMIN }]
        : [{ id: 'r-emp', code: 'employee' }],
    ),
  };
  const defaultsRepo = { clearViewReferences: vi.fn(async () => undefined) };
  const txRunner = { run: vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => fn({})) };
  const events = { emit: vi.fn(async () => undefined) };
  const projects = {
    rolesIn: vi.fn(async () => ({})),
    freshViewScopeFor: vi.fn(async () => ({ visibleProjectIds: [] })),
    projectTypeOf: vi.fn(async () => null),
  };
  const catalog = { typeById: vi.fn(async () => null) };
  const service = new SavedViewsService(
    repo as never,
    projects as never,
    catalog as never,
    undefined,
    roles as never,
    defaultsRepo as never,
    txRunner as never,
    events as never,
  );
  return { service, repo, defaultsRepo, events };
}

describe('SavedViewsService company-уровень и resolveFilterTree (I-F1, I-F3, #1319)', () => {
  it('не-админ получает 403 при создании level=company; админ создаёт и эмитит WS-событие', async () => {
    const { service, events } = makeService();
    const body: CreateSavedViewBody = {
      name: 'Общий фильтр',
      entity: 'task',
      scope: { kind: 'journal', viewKey: 'tasks.list' },
      level: 'company',
      filter: [],
      includeColumns: false,
      sort: [],
      totals: [],
      columns: [],
    };

    await expect(service.create(regularUser, body)).rejects.toThrowError(DomainException);
    const created = await service.create(adminUser, body);
    expect(created.level).toBe('company');
    expect(events.emit).toHaveBeenCalledWith(
      expect.anything(),
      VIEWS_EVENTS.COMPANY_FILTERS_CHANGED,
      expect.objectContaining({ kind: 'filter' }),
      expect.objectContaining({ actorId: U_ADMIN }),
    );
  });

  it('удаление и перевод company → personal транзакционно чистят ссылки в defaults/prefs', async () => {
    const { service, defaultsRepo } = makeService();
    await service.create(adminUser, {
      name: 'Общий',
      entity: 'task',
      scope: { kind: 'journal', viewKey: 'tasks.list' },
      level: 'company',
      filter: [],
      includeColumns: false,
      sort: [],
      totals: [],
      columns: [],
    });

    await service.update(adminUser, VIEW_1, { level: 'personal' });
    expect(defaultsRepo.clearViewReferences).toHaveBeenCalledWith(
      expect.anything(),
      VIEW_1,
      U_ADMIN,
    );

    await service.remove(adminUser, VIEW_1);
    expect(defaultsRepo.clearViewReferences).toHaveBeenCalledWith(expect.anything(), VIEW_1);
  });

  it('resolveFilterTree отдаёт 404 на чужой personal и 422 на несовпадение entity', async () => {
    const { service } = makeService();
    await service.create(adminUser, {
      name: 'Личный админа',
      entity: 'task',
      scope: { kind: 'journal' },
      level: 'personal',
      filter: [],
      filterTree: {
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'тест' }],
      },
      includeColumns: false,
      sort: [],
      totals: [],
      columns: [],
    });

    await expect(service.resolveFilterTree(VIEW_1, 'task', regularUser)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    await expect(service.resolveFilterTree(VIEW_1, 'letter', adminUser)).rejects.toMatchObject({
      code: ErrorCode.LIST_FIELD_INVALID,
    });
    const tree = await service.resolveFilterTree(VIEW_1, 'task', adminUser);
    expect(tree.items).toHaveLength(1);
  });

  it('ListExportService возвращает 422 для неэкспортируемых сущностей (например, meeting)', async () => {
    const exportSvc = new ListExportService(
      [],
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      exportSvc.create(adminUser, {
        entity: 'meeting',
        scope: { kind: 'journal' },
        filter: [],
        sort: [],
        columns: [{ field: 'title' }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_FIELD_INVALID, httpStatus: 422 });
  });
});
