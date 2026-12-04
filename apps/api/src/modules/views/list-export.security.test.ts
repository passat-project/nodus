import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { csvCell } from '../../core/lists/list-csv.js';
import { ListExportService } from './list-export.service.js';

/** Unit-тесты защиты CSV-выгрузки: SEC-13, SEC-14, SEC-15. */
describe('ListExportService security (SEC-13, SEC-14, SEC-15)', () => {
  it('csvCell экранирует ведущий пробел перед формулой, вертикальную черту и полноширинные знаки (SEC-13)', () => {
    expect(csvCell(' =1+1')).toBe("' =1+1");
    expect(csvCell('|calc')).toBe("'|calc");
    expect(csvCell('＝SUM(A1)')).toBe("'＝SUM(A1)");
    expect(csvCell('Обычный текст')).toBe('Обычный текст');
  });

  it('отклоняет экспорт с 404 при выключенном фичефлаге модуля и с 422 при дублях колонок (SEC-14, SEC-15)', async () => {
    const source = { supports: () => true, count: vi.fn(async () => 1), rows: vi.fn() };
    const featureFlags = { isEnabled: vi.fn(async () => false) };
    const service = new ListExportService(
      [source as never],
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { definitions: vi.fn(async () => []) } as never,
      featureFlags as never,
    );

    await expect(
      service.create({ id: 'u1', permissions: [] } as never, {
        entity: 'task',
        scope: { kind: 'all' } as never,
        filter: [],
        sort: [],
        columns: [{ field: 'title' }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    featureFlags.isEnabled.mockResolvedValue(true);
    await expect(
      service.create({ id: 'u1', permissions: [] } as never, {
        entity: 'task',
        scope: { kind: 'all' } as never,
        filter: [],
        sort: [],
        columns: [{ field: 'title' }, { field: 'title' }],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LIST_EXPORT_COLUMN_INVALID });
  });

  it('фоновый run перепроверяет активность пользователя и использует свежие права вместо actorJson (SEC-15)', async () => {
    const repo = {
      findById: vi.fn(async () => ({
        id: 'exp-1',
        status: 'queued',
        entity: 'task',
        requestedBy: 'u-fired',
        actorJson: ['task.manage_any'],
        scopeJson: { kind: 'all' },
        filterJson: [],
        sortJson: [],
        columnsJson: [{ field: 'title' }],
      })),
      markRunning: vi.fn(async () => undefined),
      markFailed: vi.fn(async () => undefined),
      markDone: vi.fn(async () => undefined),
    };
    const profiles = { filterActiveUserIds: vi.fn(async () => []) };
    const roles = { effectivePermissions: vi.fn(async () => []) };
    const service = new ListExportService(
      [],
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      { definitions: vi.fn(async () => []) } as never,
      { isEnabled: vi.fn(async () => true) } as never,
      profiles as never,
      roles as never,
    );

    await service.run('exp-1');

    expect(repo.markFailed).toHaveBeenCalledWith('exp-1', 'export failed');
    expect(repo.markDone).not.toHaveBeenCalled();
  });
});
