import { stat, unlink } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import {
  ErrorCode,
  updateSavedViewBodySchema,
  type AuthUser,
  type CreateListExportBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { FileStorage } from '../../core/ports/file-storage.port.js';
import type { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import { writeExportCsvTempFile } from './list-export.helper.js';
import { ListExportService } from './list-export.service.js';
import type { ListExportSource } from './list-export-source.port.js';
import type { ListExportsRepository } from './list-exports.repository.js';
import type { ViewsExportQueue } from './views-export.queue.js';
import { SavedViewsService } from './saved-views.service.js';
import type { SavedViewsRepository } from './saved-views.repository.js';
import { FilterDefaultsService } from './filter-defaults.service.js';

const USER: AuthUser = {
  id: '00000000-0000-4000-8000-000000000010',
  email: 'u@nodus.local',
  displayName: 'Пользователь',
  permissions: [],
};

/** Регрессионные тесты модуля `views`: CSV-поток, отказы очереди/4xx, ACL и TOCTOU видов. */
describe('Views: CSV streaming, отказы очереди и контроль доступа сохранённых видов', () => {
  it('updateSavedViewBodySchema отклоняет пустой PATCH {}', () => {
    expect(updateSavedViewBodySchema.safeParse({}).success).toBe(false);
    expect(updateSavedViewBodySchema.safeParse({ name: 'Мой вид' }).success).toBe(true);
  });

  it('writeExportCsvTempFile потоково пишет CSV и удаляет временный файл при превышении maxRows/maxBytes', async () => {
    const cf = { definitions: vi.fn().mockResolvedValue([]) } as unknown as CustomFieldRegistry;
    const makeSource = (count: number, cellText = 'abc'): ListExportSource => ({
      supports: () => true,
      count: vi.fn().mockResolvedValue(count),
      async *rows() {
        for (let i = 0; i < count; i += 1) {
          yield { id: `row-${i}`, values: { title: `${cellText}-${i}` } };
        }
      },
    });
    const query = {
      entity: 'task' as const,
      scope: { kind: 'journal' as const },
      filter: [],
      sort: [],
    };
    const cols: CreateListExportBody['columns'] = [{ field: 'title' }];

    const ok = await writeExportCsvTempFile(USER, query, cols, makeSource(3), cf);
    expect(ok.rowCount).toBe(3);
    expect(ok.size).toBeGreaterThan(0);
    await expect(stat(ok.filePath)).resolves.toBeDefined();
    await unlink(ok.filePath).catch(() => undefined);

    await expect(
      writeExportCsvTempFile(USER, query, cols, makeSource(5), cf, { maxRows: 2 }),
    ).rejects.toMatchObject({ httpStatus: 422 });

    await expect(
      writeExportCsvTempFile(USER, query, cols, makeSource(5, 'x'.repeat(200)), cf, {
        maxBytes: 120,
      }),
    ).rejects.toMatchObject({ httpStatus: 413 });
  });

  it('ListExportService.create при сбое enqueue помечает задачу failed и возвращает 503', async () => {
    const source: ListExportSource = {
      supports: () => true,
      count: vi.fn().mockResolvedValue(10_000),
      async *rows() {},
    };
    const repo = {
      deleteExpired: vi.fn().mockResolvedValue([]),
      countActiveByUser: vi.fn().mockResolvedValue(0),
      create: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue(undefined),
    } as unknown as ListExportsRepository;
    const queue = {
      enqueue: vi.fn().mockRejectedValue(new Error('redis down')),
    } as unknown as ViewsExportQueue;
    const storage = { save: vi.fn(), remove: vi.fn() } as unknown as FileStorage;
    const signedUrls = { fileContentUrl: vi.fn() } as unknown as SignedUrlService;
    const cf = { definitions: vi.fn().mockResolvedValue([]) } as unknown as CustomFieldRegistry;

    const svc = new ListExportService([source], repo, queue, storage, signedUrls, cf);
    const body: CreateListExportBody = {
      entity: 'task',
      scope: { kind: 'journal' },
      filter: [],
      sort: [],
      columns: [{ field: 'title' }],
    };

    await expect(svc.create(USER, body)).rejects.toMatchObject({
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: 503,
    });
    expect(repo.markFailed).toHaveBeenCalledTimes(1);
  });

  it('ListExportService.run переводит 4xx DomainException в markFailed + UnrecoverableError', async () => {
    const source: ListExportSource = {
      supports: () => true,
      count: vi.fn().mockResolvedValue(1),
      // eslint-disable-next-line require-yield
      async *rows() {
        throw new DomainException(ErrorCode.FORBIDDEN, 'Нет доступа', undefined, 403);
      },
    };
    const repo = {
      findById: vi.fn().mockResolvedValue({
        id: 'exp-1',
        status: 'queued',
        entity: 'task',
        requestedBy: USER.id,
        scopeJson: { kind: 'all' },
        filterJson: [],
        filterTreeJson: null,
        sortJson: [],
        columnsJson: [{ field: 'title' }],
        actorJson: [],
      }),
      markRunning: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue(undefined),
    } as unknown as ListExportsRepository;
    const svc = new ListExportService(
      [source],
      repo,
      { enqueue: vi.fn() } as unknown as ViewsExportQueue,
      { save: vi.fn(), remove: vi.fn() } as unknown as FileStorage,
      { fileContentUrl: vi.fn() } as unknown as SignedUrlService,
      { definitions: vi.fn().mockResolvedValue([]) } as unknown as CustomFieldRegistry,
    );

    await expect(svc.run('exp-1')).rejects.toBeInstanceOf(UnrecoverableError);
    expect(repo.markFailed).toHaveBeenCalledWith('exp-1', 'export failed');
  });

  it('SavedViewsService.update перепроверяет уровень и видимость по locked внутри транзакции', async () => {
    const lockedRow = {
      id: 'v-1',
      entity: 'task',
      name: 'Вид',
      level: 'company',
      scopeKind: 'journal',
      ownerId: null,
      projectId: null,
      registryId: null,
      viewKey: 'tasks',
      isDefault: false,
      sortOrder: 0,
      columnsJson: [],
      filterJson: [],
      configJson: null,
      sortJson: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const repo = {
      findById: vi.fn().mockResolvedValue({ ...lockedRow, level: 'personal', ownerId: USER.id }),
      lockById: vi.fn().mockResolvedValue(lockedRow),
      update: vi.fn(),
    } as unknown as SavedViewsRepository;
    const roles = { effectiveRoles: vi.fn().mockResolvedValue([]) };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => unknown) => fn({})) };
    const svc = new SavedViewsService(
      repo,
      {} as never,
      {} as never,
      undefined,
      roles as never,
      undefined,
      txRunner as never,
    );

    // К моменту лока вид уже стал company: у обычного пользователя без роли ADMIN — 403 FORBIDDEN.
    await expect(svc.update(USER, 'v-1', { name: 'Новое имя' })).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('FilterDefaultsService.upsertUserPref отклоняет скрытый locked-вид с 404', async () => {
    const lockedForeign = {
      id: 'v-1',
      entity: 'task',
      level: 'personal',
      scopeKind: 'journal',
      ownerId: '00000000-0000-4000-8000-000000000999',
      projectId: null,
      registryId: null,
      viewKey: 'tasks',
    };
    const viewsRepo = {
      findById: vi.fn().mockResolvedValue({ ...lockedForeign, ownerId: USER.id }),
      lockById: vi.fn().mockResolvedValue(lockedForeign),
    };
    const viewsService = {
      canViewById: vi.fn().mockResolvedValue(true),
      canViewRow: vi.fn().mockResolvedValue(true),
    };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => unknown) => fn({})) };
    const svc = new FilterDefaultsService(
      {} as never,
      viewsRepo as never,
      viewsService as never,
      txRunner as never,
      {} as never,
    );

    await expect(
      svc.upsertUserPref(USER, 'tasks', {
        entity: 'task',
        pinned: { kind: 'view', viewId: 'v-1' },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    // Подтверждаем, что отказ произошёл именно после lockById на синхронной проверке locked внутри tx.
    expect(viewsRepo.lockById).toHaveBeenCalledTimes(1);
  });
});
