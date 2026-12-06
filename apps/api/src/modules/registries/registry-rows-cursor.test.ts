import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { encodeCursor } from '../../core/pagination/cursor.util.js';
import { RegistryRowsQueryService } from './registry-rows-query.service.js';

const REG_ID = '00000000-0000-4000-8000-000000000101';
const ROW_ID = '00000000-0000-4000-8000-000000000201';
const FIELD_NUM = '00000000-0000-4000-8000-000000000301';

const USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'u@nodus.by',
  displayName: 'Тест',
  permissions: [],
};

/** Собирает RegistryRowsQueryService с числовой колонкой для проверки Decimal-курсора (CTR-01). */
function makeService() {
  const rows = {
    page: vi.fn(async () => ({ ids: [], sortValues: [] })),
    findManyByIds: vi.fn(async () => []),
  };
  const service = new RegistryRowsQueryService(
    { findById: vi.fn(async () => ({ id: REG_ID, name: 'Реестр', archivedAt: null })) } as never,
    rows as never,
    {
      resolveActor: vi.fn(async () => ({ userId: USER.id, canManage: true })),
      viewerAccessFor: vi.fn(() => ({
        canView: true,
        canCreate: true,
        canEdit: true,
        canDelete: true,
        canManage: true,
      })),
      resolveVisibilityFilter: vi.fn(async () => ({ hiddenProjectIds: [], hiddenTaskIds: [] })),
    } as never,
    { hydrateMany: vi.fn(async () => []) } as never,
    {
      definitions: vi.fn(async () => [{ id: FIELD_NUM, type: 'number', name: 'Сумма' }]),
    } as never,
    { refsFor: vi.fn(async () => []) } as never,
    { visibleFor: vi.fn(async () => true) } as never,
    { visibleFor: vi.fn(async () => true) } as never,
    { visibleFor: vi.fn(async () => true) } as never,
  );
  return { service, rows };
}

describe('RegistryRowsQueryService: строковый numeric-курсор (CTR-01)', () => {
  it('принимает конечную числовую строку (Decimal из PostgreSQL) и отклоняет нечисловой мусор', async () => {
    const { service, rows } = makeService();
    const validCursor = encodeCursor({ o: ['1234.50'], id: ROW_ID });

    const res = await service.list(USER, REG_ID, {
      limit: 20,
      cursor: validCursor,
      sort: [{ field: `cf.${FIELD_NUM}`, dir: 'desc' }],
    });
    expect(res.items).toEqual([]);
    expect(rows.page).toHaveBeenCalledTimes(1);

    const invalidCursor = encodeCursor({ o: ['not-a-number'], id: ROW_ID });
    await expect(
      service.list(USER, REG_ID, {
        limit: 20,
        cursor: invalidCursor,
        sort: [{ field: `cf.${FIELD_NUM}`, dir: 'desc' }],
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      httpStatus: 400,
    });
  });
});
