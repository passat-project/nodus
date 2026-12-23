import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type ListRegistryRowsQuery } from '@nodus/contracts';

import { encodeCursor } from '../../core/pagination/cursor.util.js';
import {
  FIELD_ID,
  FIELD_NUM,
  makeRegistry,
  makeRegistryQueryDeps as makeDeps,
  makeRow,
  NOW,
  PROJ_ID,
  REG_ID,
  ROW_ID,
  ROW_ID_2,
  TASK_ID,
  testUser as user,
} from './registry-rows-query.test-helper.js';

describe('RegistryRowsQueryService (#636)', () => {
  it('list: отклоняет доступ без права view, к отсутствующему и архивному реестру как 404', async () => {
    const { service: noReg } = makeDeps({ registry: null });
    await expect(
      noReg.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const { service: noView } = makeDeps({ canView: false });
    await expect(
      noView.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const { service: archUser } = makeDeps({
      registry: makeRegistry({ archivedAt: NOW }),
      canManage: false,
    });
    await expect(
      archUser.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
    });

    const { service: archAdmin } = makeDeps({
      registry: makeRegistry({ archivedAt: NOW }),
      canManage: true,
      pageIds: [],
      rawRows: [],
    });
    const res = await archAdmin.list(user, REG_ID, { limit: 20 } as ListRegistryRowsQuery);
    expect(res.items).toEqual([]);
  });

  it('list: проверяет видимость scopeKind project/task и отклоняет скрытую рамку 404', async () => {
    const { service: badProj } = makeDeps({ projRefs: [] });
    await expect(
      badProj.list(user, REG_ID, {
        limit: 20,
        scopeKind: 'project',
        scopeId: PROJ_ID,
      } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_SCOPE_FORBIDDEN, httpStatus: 404 });

    const { service: badTask } = makeDeps({ taskVisible: false });
    await expect(
      badTask.list(user, REG_ID, {
        limit: 20,
        scopeKind: 'task',
        scopeId: TASK_ID,
      } as ListRegistryRowsQuery),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_SCOPE_FORBIDDEN, httpStatus: 404 });

    const { service: okFolder, rows } = makeDeps();
    await okFolder.list(user, REG_ID, {
      limit: 20,
      scopeKind: 'node',
      scopeId: PROJ_ID,
    } as ListRegistryRowsQuery);
    expect(rows.page).toHaveBeenCalledTimes(1);
  });

  it('list: поддерживает search, ext-фильтры, сортировку, группы, итоги и скрытые проекты', async () => {
    const { service, rows, access } = makeDeps({
      hiddenProjectIds: ['00000000-0000-4000-8000-000000000099'],
      pageIds: [ROW_ID, ROW_ID_2],
      sortValues: [
        ['А', 1],
        ['Б', 2],
      ],
      rawRows: [makeRow(ROW_ID, 'Первая'), makeRow(ROW_ID_2, 'Вторая')],
    });
    const res = await service.list(user, REG_ID, {
      limit: 1,
      search: 'Перв',
      filter: [{ kind: 'field', field: `cf.${FIELD_ID}`, op: 'contains', value: 'Перв' }],
      sort: [{ field: 'createdAt', dir: 'asc' }],
      group: { field: `cf.${FIELD_ID}` },
      totals: [{ fn: 'count' }, { field: `cf.${FIELD_NUM}`, fn: 'sum' }],
    });

    expect(access.resolveVisibilityFilter).toHaveBeenCalledWith(user, { registryId: REG_ID });
    expect(res.items).toHaveLength(1);
    expect(res.nextCursor).toBeTruthy();
    expect(res.groups).toEqual([
      {
        key: 'А',
        count: 2,
        totals: [
          { fn: 'count', value: 10 },
          { fn: 'sum', value: 20 },
        ],
      },
    ]);
    expect(res.totals).toEqual([
      { fn: 'count', value: 2 },
      { fn: 'sum', value: 15 },
    ]);
    expect(rows.groups).toHaveBeenCalledTimes(1);
    expect(rows.totals).toHaveBeenCalledTimes(1);
  });

  it('list: при переданном cursor не пересчитывает groups/totals и возвращает пустой список при отсутствии строк', async () => {
    const { service, rows } = makeDeps({ pageIds: [], sortValues: [], rawRows: [] });
    const cursor = encodeCursor({ o: [NOW.toISOString()], id: ROW_ID });
    const res = await service.list(user, REG_ID, {
      limit: 20,
      cursor,
      group: { field: 'createdAt' },
      totals: [{ fn: 'count' }],
    });

    expect(res.items).toEqual([]);
    expect(res.nextCursor).toBeNull();
    expect(rows.groups).not.toHaveBeenCalled();
    expect(rows.totals).not.toHaveBeenCalled();
  });

  it('getById, lookup и requireRegistryAccess(create): проверяют видимость контекста и право создания', async () => {
    const { service } = makeDeps({ rawRows: [makeRow(ROW_ID, 'Видимая')] });
    const one = await service.getById(user, REG_ID, ROW_ID);
    expect(one.id).toBe(ROW_ID);

    const { service: hidden } = makeDeps({ contextVisible: false });
    await expect(hidden.getById(user, REG_ID, ROW_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const lookupRes = await service.lookup(user, REG_ID, { search: 'Вид', limit: 10 });
    expect(lookupRes.items).toEqual([
      { id: ROW_ID, registryId: REG_ID, label: 'Видимая', subtitle: null },
    ]);

    const { service: noCreate } = makeDeps({ canCreate: false });
    await expect(noCreate.requireRegistryAccess(user, REG_ID, 'create')).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
  });

  it('list: при пустой выдаче переключает раскладку и пересчитывает groups и totals (#1807)', async () => {
    const { service, rows } = makeDeps({
      rawRows: [makeRow(ROW_ID, 'Первая')],
    });
    const hasSqlTerm = (where: unknown, term: string) => JSON.stringify(where).includes(term);

    vi.mocked(rows.page as (...args: unknown[]) => unknown).mockImplementation((where: unknown) =>
      Promise.resolve(
        hasSqlTerm(where, 'перв')
          ? { ids: [ROW_ID], sortValues: [[NOW.toISOString()]] }
          : { ids: [], sortValues: [] },
      ),
    );
    vi.mocked(rows.groups as (...args: unknown[]) => unknown).mockImplementation((where: unknown) =>
      Promise.resolve(hasSqlTerm(where, 'перв') ? [{ key: 'П', count: 1, totals: [1, 42] }] : []),
    );
    vi.mocked(rows.totals as (...args: unknown[]) => unknown).mockImplementation((where: unknown) =>
      Promise.resolve(
        hasSqlTerm(where, 'перв') ? { count: 1, t0: 1, t1: 42 } : { count: 0, t0: 0, t1: 0 },
      ),
    );

    const res = await service.list(user, REG_ID, {
      limit: 20,
      search: 'gthd',
      group: { field: `cf.${FIELD_ID}` },
      totals: [{ fn: 'count' }, { field: `cf.${FIELD_NUM}`, fn: 'sum' }],
    });

    expect(res.items).toHaveLength(1);
    expect(res.groups).toEqual([
      {
        key: 'П',
        count: 1,
        totals: [
          { fn: 'count', value: 1 },
          { fn: 'sum', value: 42 },
        ],
      },
    ]);
    expect(res.totals).toEqual([
      { fn: 'count', value: 1 },
      { fn: 'sum', value: 42 },
    ]);
    expect(rows.page).toHaveBeenCalledTimes(2);
    expect(rows.groups).toHaveBeenCalledTimes(2);
    expect(rows.totals).toHaveBeenCalledTimes(2);

    // Проверка защиты конца пагинации через probe (cursor + непустой probe блокирует fallback).
    vi.clearAllMocks();
    vi.mocked(rows.page as (...args: unknown[]) => unknown).mockImplementation(
      (where: unknown, _s: unknown, cursor: unknown, limit: unknown) => {
        if (hasSqlTerm(where, 'gthd') && cursor === undefined && limit === 1) {
          return Promise.resolve({ ids: [ROW_ID], sortValues: [[NOW.toISOString()]] });
        }
        return Promise.resolve({ ids: [], sortValues: [] });
      },
    );
    const blocked = await service.list(user, REG_ID, {
      limit: 20,
      search: 'gthd',
      cursor: encodeCursor({ o: [NOW.toISOString()], id: ROW_ID }),
    });
    expect(blocked.items).toEqual([]);
    expect(rows.page).toHaveBeenCalledTimes(2);
  });

  it('lookup: при 0 совпадений переключает раскладку, при успехе делает 1 вызов (#1807)', async () => {
    const { service, rows } = makeDeps({
      rawRows: [makeRow(ROW_ID, 'Видимая')],
    });
    const direct = await service.lookup(user, REG_ID, { search: 'вид', limit: 10 });
    expect(direct.items).toHaveLength(1);
    expect(rows.page).toHaveBeenCalledTimes(1);

    vi.mocked(rows.page as (...args: unknown[]) => unknown)
      .mockClear()
      .mockImplementation((where: unknown) =>
        Promise.resolve(
          JSON.stringify(where).includes('вид')
            ? { ids: [ROW_ID], sortValues: [[NOW.toISOString()]] }
            : { ids: [], sortValues: [] },
        ),
      );
    const fallback = await service.lookup(user, REG_ID, { search: 'dbl', limit: 10 });
    expect(fallback.items).toEqual([
      { id: ROW_ID, registryId: REG_ID, label: 'Видимая', subtitle: null },
    ]);
    expect(rows.page).toHaveBeenCalledTimes(2);
  });
});
